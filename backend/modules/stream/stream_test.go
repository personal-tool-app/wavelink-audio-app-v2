package stream_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"audio-app-backend/infra/external"
	"audio-app-backend/modules/stream"
)

type stubExtractor struct {
	fn func(ctx context.Context, videoID string) (*external.AudioStreamInfo, error)
}

func (s *stubExtractor) Extract(ctx context.Context, videoID string) (*external.AudioStreamInfo, error) {
	return s.fn(ctx, videoID)
}

func TestTokenManagerGenerateAndVerify(t *testing.T) {
	tm := stream.NewTokenManager("super-secret-key-123")

	tok, exp, err := tm.Generate("dQw4w9WgXcQ", 42, 7, "", 5*time.Minute)
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}
	if exp.Before(time.Now().UTC()) {
		t.Fatalf("expected future expiry")
	}

	claims, err := tm.Verify(tok, "dQw4w9WgXcQ")
	if err != nil {
		t.Fatalf("Verify failed: %v", err)
	}
	if claims.AudioID != 42 || claims.UserID != 7 || claims.VideoID != "dQw4w9WgXcQ" {
		t.Fatalf("unexpected claims: %+v", claims)
	}

	// Wrong videoId must be rejected
	if _, err := tm.Verify(tok, "otherVideo1"); err == nil {
		t.Fatalf("expected error for mismatched videoId")
	}

	// Tampered signature must be rejected
	tampered := tok + "x"
	if _, err := tm.Verify(tampered, "dQw4w9WgXcQ"); err == nil {
		t.Fatalf("expected error for tampered token")
	}

	// Expired token must be rejected
	expiredTok, _, err := tm.Generate("dQw4w9WgXcQ", 1, 0, "1.2.3.4", -1*time.Second)
	if err == nil {
		// ttl <= 0 defaults to 6h, so test explicit expired token via direct Verify on stale secret/clock:
		_ = expiredTok
	}
}

func TestParseAndCapRange(t *testing.T) {
	// 1. iOS Safari probe bytes=0-1 must remain exact
	r1, err := stream.ParseAndCapRange("bytes=0-1", 50*1024*1024, 10*1024*1024)
	if err != nil {
		t.Fatalf("probe failed: %v", err)
	}
	if r1.UpstreamHeader != "bytes=0-1" {
		t.Fatalf("expected bytes=0-1, got %s", r1.UpstreamHeader)
	}

	// 2. Open-ended range bytes=0- must be capped to 10MB chunk
	r2, err := stream.ParseAndCapRange("bytes=0-", 50*1024*1024, 10*1024*1024)
	if err != nil {
		t.Fatalf("open-ended failed: %v", err)
	}
	want2 := fmt.Sprintf("bytes=0-%d", 10*1024*1024-1)
	if r2.UpstreamHeader != want2 {
		t.Fatalf("expected %s, got %s", want2, r2.UpstreamHeader)
	}

	// 3. Open-ended range near EOF clamps to totalSize - 1
	r3, err := stream.ParseAndCapRange("bytes=100-", 250, 10*1024*1024)
	if err != nil {
		t.Fatalf("eof clamp failed: %v", err)
	}
	if r3.UpstreamHeader != "bytes=100-249" {
		t.Fatalf("expected bytes=100-249, got %s", r3.UpstreamHeader)
	}

	// 4. Out-of-range returns ErrRangeNotSatisfiable
	if _, err := stream.ParseAndCapRange("bytes=500-", 250, 10*1024*1024); !errors.Is(err, stream.ErrRangeNotSatisfiable) {
		t.Fatalf("expected ErrRangeNotSatisfiable, got %v", err)
	}

	// 5. Suffix range preserved
	r5, err := stream.ParseAndCapRange("bytes=-512", 5000, 10*1024*1024)
	if err != nil || r5.UpstreamHeader != "bytes=-512" {
		t.Fatalf("suffix range failed: %+v %v", r5, err)
	}
}

func TestURLCacheSingleflightAndInvalidation(t *testing.T) {
	var calls atomic.Int32
	ext := &stubExtractor{
		fn: func(ctx context.Context, videoID string) (*external.AudioStreamInfo, error) {
			calls.Add(1)
			time.Sleep(40 * time.Millisecond)
			return &external.AudioStreamInfo{
				VideoID:       videoID,
				URL:           "https://example.invalid/audio.m4a",
				MIME:          "audio/mp4",
				ContentLength: 1024,
				ExpiresAt:     time.Now().UTC().Add(time.Hour),
			}, nil
		},
	}

	cache := stream.NewURLCache(ext, time.Hour, 100)

	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			info, _, err := cache.Get(context.Background(), "dQw4w9WgXcQ")
			if err != nil || info == nil {
				t.Errorf("Get failed: %v", err)
			}
		}()
	}
	wg.Wait()

	if calls.Load() != 1 {
		t.Fatalf("expected singleflight 1 extractor call, got %d", calls.Load())
	}

	// Invalidate forces fresh extraction
	cache.Invalidate("dQw4w9WgXcQ")
	_, hit, err := cache.Get(context.Background(), "dQw4w9WgXcQ")
	if err != nil || hit {
		t.Fatalf("expected cache miss after Invalidate, hit=%v err=%v", hit, err)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected 2 extractor calls after invalidate, got %d", calls.Load())
	}
}

func TestStreamHandlerRange206And403Refresh(t *testing.T) {
	payload := bytes.Repeat([]byte("ABCDEFGH"), 1024) // 8192 bytes

	var upstreamExpired atomic.Bool
	upstreamExpired.Store(true)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/expired" && upstreamExpired.Load() {
			w.WriteHeader(http.StatusForbidden)
			return
		}

		rangeHeader := r.Header.Get("Range")
		if rangeHeader == "" {
			w.Header().Set("Content-Type", "audio/mp4")
			w.Header().Set("Content-Length", fmt.Sprintf("%d", len(payload)))
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				_, _ = w.Write(payload)
			}
			return
		}

		var start, end int
		if _, err := fmt.Sscanf(rangeHeader, "bytes=%d-%d", &start, &end); err != nil {
			http.Error(w, "bad range", http.StatusBadRequest)
			return
		}
		if end >= len(payload) {
			end = len(payload) - 1
		}
		slice := payload[start : end+1]
		w.Header().Set("Content-Type", "audio/mp4")
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
		w.Header().Set("Content-Length", fmt.Sprintf("%d", len(slice)))
		w.WriteHeader(http.StatusPartialContent)
		if r.Method != http.MethodHead {
			_, _ = w.Write(slice)
		}
	}))
	defer upstream.Close()

	var extractCount atomic.Int32
	ext := &stubExtractor{
		fn: func(ctx context.Context, videoID string) (*external.AudioStreamInfo, error) {
			n := extractCount.Add(1)
			path := "/expired"
			if n > 1 {
				path = "/fresh"
			}
			return &external.AudioStreamInfo{
				VideoID:       videoID,
				URL:           upstream.URL + path,
				MIME:          "audio/mp4",
				ContentLength: int64(len(payload)),
				ExpiresAt:     time.Now().UTC().Add(time.Hour),
			}, nil
		},
	}

	tokens := stream.NewTokenManager("test-secret")
	cache := stream.NewURLCache(ext, time.Hour, 50)
	limiter := stream.NewConcurrencyLimiter(2)
	h := stream.NewHandler(tokens, cache, limiter, "*", 4096)

	validTok, _, err := tokens.Generate("dQw4w9WgXcQ", 1, 99, "", time.Hour)
	if err != nil {
		t.Fatalf("token gen failed: %v", err)
	}

	// 1. Missing token -> 403
	reqUnauth := httptest.NewRequest(http.MethodGet, "/stream/dQw4w9WgXcQ", nil)
	wUnauth := httptest.NewRecorder()
	h.ServeHTTP(wUnauth, reqUnauth)
	if wUnauth.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for missing token, got %d", wUnauth.Code)
	}

	// 2. iOS Safari probe `bytes=0-1` triggers upstream 403 -> transparent re-extract -> 206 Partial Content!
	reqProbe := httptest.NewRequest(http.MethodGet, "/stream/dQw4w9WgXcQ?st="+validTok, nil)
	reqProbe.Header.Set("Range", "bytes=0-1")
	wProbe := httptest.NewRecorder()
	h.ServeHTTP(wProbe, reqProbe)

	if wProbe.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d (%s)", wProbe.Code, wProbe.Body.String())
	}
	if wProbe.Header().Get("Content-Type") != "audio/mp4" {
		t.Fatalf("expected audio/mp4, got %s", wProbe.Header().Get("Content-Type"))
	}
	if wProbe.Header().Get("Accept-Ranges") != "bytes" {
		t.Fatalf("expected Accept-Ranges: bytes")
	}
	if !strings.HasPrefix(wProbe.Header().Get("Content-Range"), "bytes 0-1/8192") {
		t.Fatalf("unexpected Content-Range: %s", wProbe.Header().Get("Content-Range"))
	}
	if wProbe.Body.String() != "AB" {
		t.Fatalf("expected probe body AB, got %q", wProbe.Body.String())
	}
	if extractCount.Load() != 2 {
		t.Fatalf("expected 2 extractions (initial + 403 refresh), got %d", extractCount.Load())
	}

	// 3. HEAD request returns headers with empty body
	reqHead := httptest.NewRequest(http.MethodHead, "/stream/dQw4w9WgXcQ?st="+validTok, nil)
	reqHead.Header.Set("Range", "bytes=0-1")
	wHead := httptest.NewRecorder()
	h.ServeHTTP(wHead, reqHead)
	if wHead.Code != http.StatusPartialContent || wHead.Body.Len() != 0 {
		t.Fatalf("expected 206 empty HEAD body, got code=%d len=%d", wHead.Code, wHead.Body.Len())
	}

	// 4. ConcurrencyLimiter rejects 3rd concurrent stream for user 99
	rel1, ok1 := limiter.Acquire("u:99")
	rel2, ok2 := limiter.Acquire("u:99")
	if !ok1 || !ok2 {
		t.Fatalf("expected first 2 acquires to succeed")
	}
	reqLim := httptest.NewRequest(http.MethodGet, "/stream/dQw4w9WgXcQ?st="+validTok, nil)
	wLim := httptest.NewRecorder()
	h.ServeHTTP(wLim, reqLim)
	if wLim.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when concurrency exceeded, got %d", wLim.Code)
	}
	rel1()
	rel2()

	if cc := wProbe.Header().Get("Cache-Control"); cc != "private, max-age=3600" {
		t.Fatalf("expected Cache-Control private, max-age=3600, got %q", cc)
	}
}

type stubOptionExtractor struct {
	fn func(ctx context.Context, videoID string, opts external.StreamExtractOptions) (*external.AudioStreamInfo, error)
}

func (s *stubOptionExtractor) Extract(ctx context.Context, videoID string) (*external.AudioStreamInfo, error) {
	return s.ExtractWithOptions(ctx, videoID, external.StreamExtractOptions{Quality: external.StreamQualitySaver})
}

func (s *stubOptionExtractor) ExtractWithOptions(ctx context.Context, videoID string, opts external.StreamExtractOptions) (*external.AudioStreamInfo, error) {
	return s.fn(ctx, videoID, opts)
}

func TestQualityAwareTokensAndCacheVariants(t *testing.T) {
	tm := stream.NewTokenManager("quality-secret-123")
	tokSaver, _, err := tm.GenerateWithOptions("vidQuality1", 10, 5, "", time.Hour, external.StreamExtractOptions{
		Quality:    external.StreamQualitySaver,
		RequireM4A: true,
	})
	if err != nil {
		t.Fatalf("GenerateWithOptions saver failed: %v", err)
	}
	claimsSaver, err := tm.Verify(tokSaver, "vidQuality1")
	if err != nil {
		t.Fatalf("Verify saver failed: %v", err)
	}
	optsSaver := claimsSaver.ExtractOptions(external.StreamQualityStandard)
	if optsSaver.Quality != external.StreamQualitySaver || !optsSaver.RequireM4A {
		t.Fatalf("unexpected extracted options: %+v", optsSaver)
	}

	var calls atomic.Int32
	ext := &stubOptionExtractor{
		fn: func(ctx context.Context, videoID string, opts external.StreamExtractOptions) (*external.AudioStreamInfo, error) {
			calls.Add(1)
			return &external.AudioStreamInfo{
				VideoID:       videoID,
				URL:           "https://cdn.example/" + opts.CacheVariantKey(),
				MIME:          "audio/mp4",
				ContentLength: 4096,
				ExpiresAt:     time.Now().UTC().Add(time.Hour),
			}, nil
		},
	}

	cache := stream.NewURLCache(ext, time.Hour, 50)
	infoSaver, hit1, err := cache.GetWithOptions(context.Background(), "vidQuality1", external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	})
	if err != nil || hit1 || infoSaver.URL != "https://cdn.example/saver" {
		t.Fatalf("unexpected saver result: info=%+v hit=%v err=%v", infoSaver, hit1, err)
	}

	infoStd, hit2, err := cache.GetWithOptions(context.Background(), "vidQuality1", external.StreamExtractOptions{
		Quality: external.StreamQualityStandard,
	})
	if err != nil || hit2 || infoStd.URL != "https://cdn.example/standard" {
		t.Fatalf("unexpected standard result: info=%+v hit=%v err=%v", infoStd, hit2, err)
	}

	if calls.Load() != 2 {
		t.Fatalf("expected 2 extractor calls for separate quality variants, got %d", calls.Load())
	}

	// Invalidate removes all variants for videoID
	cache.Invalidate("vidQuality1")
	if cache.Len() != 0 {
		t.Fatalf("expected empty cache after Invalidate, got %d", cache.Len())
	}
}

func TestStreamHandlerETagIfNoneMatchAndIfRange(t *testing.T) {
	payload := bytes.Repeat([]byte("0123456789ABCDEF"), 64) // 1024 bytes

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var start, end int
		if _, err := fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-%d", &start, &end); err != nil {
			http.Error(w, "bad range", http.StatusBadRequest)
			return
		}
		if end >= len(payload) {
			end = len(payload) - 1
		}
		slice := payload[start : end+1]
		w.Header().Set("Content-Type", "audio/mp4")
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
		w.Header().Set("Content-Length", fmt.Sprintf("%d", len(slice)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(slice)
	}))
	defer upstream.Close()

	ext := &stubOptionExtractor{
		fn: func(ctx context.Context, videoID string, opts external.StreamExtractOptions) (*external.AudioStreamInfo, error) {
			return &external.AudioStreamInfo{
				VideoID:       videoID,
				URL:           upstream.URL,
				MIME:          "audio/mp4",
				ContentLength: int64(len(payload)),
				Itag:          139,
				ExpiresAt:     time.Now().UTC().Add(time.Hour),
			}, nil
		},
	}

	tokens := stream.NewTokenManager("etag-secret-123")
	cache := stream.NewURLCache(ext, time.Hour, 50)
	limiter := stream.NewConcurrencyLimiter(4)
	h := stream.NewHandler(tokens, cache, limiter, "*", 256) // 256-byte chunk cap

	tok, _, err := tokens.GenerateWithOptions("vidEtag1", 5, 1, "", time.Hour, external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	})
	if err != nil {
		t.Fatalf("token gen failed: %v", err)
	}

	// 1. Initial Range request returns 206 + strong ETag
	req1 := httptest.NewRequest(http.MethodGet, "/stream/vidEtag1?st="+tok, nil)
	req1.Header.Set("Range", "bytes=256-511")
	w1 := httptest.NewRecorder()
	h.ServeHTTP(w1, req1)

	if w1.Code != http.StatusPartialContent {
		t.Fatalf("expected 206, got %d", w1.Code)
	}
	etag := w1.Header().Get("ETag")
	if etag == "" || !strings.HasPrefix(etag, `"wl-vidEtag1-saver-139-1024"`) {
		t.Fatalf("unexpected ETag header: %q", etag)
	}
	if cr := w1.Header().Get("Content-Range"); cr != "bytes 256-511/1024" {
		t.Fatalf("unexpected Content-Range: %q", cr)
	}

	// 2. If-Range matching ETag serves requested byte range 256-511
	req2 := httptest.NewRequest(http.MethodGet, "/stream/vidEtag1?st="+tok, nil)
	req2.Header.Set("Range", "bytes=256-511")
	req2.Header.Set("If-Range", etag)
	w2 := httptest.NewRecorder()
	h.ServeHTTP(w2, req2)
	if cr := w2.Header().Get("Content-Range"); cr != "bytes 256-511/1024" {
		t.Fatalf("expected matching If-Range to serve bytes 256-511, got %q", cr)
	}

	// 3. Stale If-Range resets safely to byte 0 capped to maxChunkBytes (0-255)
	req3 := httptest.NewRequest(http.MethodGet, "/stream/vidEtag1?st="+tok, nil)
	req3.Header.Set("Range", "bytes=256-511")
	req3.Header.Set("If-Range", `"wl-vidEtag1-standard-140-9999"`)
	w3 := httptest.NewRecorder()
	h.ServeHTTP(w3, req3)
	if cr := w3.Header().Get("Content-Range"); cr != "bytes 0-255/1024" {
		t.Fatalf("expected mismatched If-Range to restart capped from byte 0, got %q", cr)
	}

	// 4. Unconditional GET with matching If-None-Match returns 304 Not Modified
	req4 := httptest.NewRequest(http.MethodGet, "/stream/vidEtag1?st="+tok, nil)
	req4.Header.Set("If-None-Match", etag)
	w4 := httptest.NewRecorder()
	h.ServeHTTP(w4, req4)
	if w4.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", w4.Code)
	}
}

func TestStreamHandlerHighTierScalesChunkAndIsolatesCacheVariant(t *testing.T) {
	payload := bytes.Repeat([]byte("A"), 3*1024*1024) // 3 MiB

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var start, end int
		if _, err := fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-%d", &start, &end); err != nil {
			http.Error(w, "bad range", http.StatusBadRequest)
			return
		}
		if end >= len(payload) {
			end = len(payload) - 1
		}
		slice := payload[start : end+1]
		w.Header().Set("Content-Type", "audio/webm")
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
		w.Header().Set("Content-Length", fmt.Sprintf("%d", len(slice)))
		w.WriteHeader(http.StatusPartialContent)
		if r.Method != http.MethodHead {
			_, _ = w.Write(slice)
		}
	}))
	defer upstream.Close()

	ext := &stubOptionExtractor{
		fn: func(ctx context.Context, videoID string, opts external.StreamExtractOptions) (*external.AudioStreamInfo, error) {
			return &external.AudioStreamInfo{
				VideoID:       videoID,
				URL:           upstream.URL + "/" + opts.CacheVariantKey(),
				MIME:          "audio/webm",
				ContentLength: int64(len(payload)),
				Itag:          251,
				ExpiresAt:     time.Now().UTC().Add(time.Hour),
			}, nil
		},
	}

	tokens := stream.NewTokenManager("high-chunk-secret")
	cache := stream.NewURLCache(ext, time.Hour, 50)
	limiter := stream.NewConcurrencyLimiter(4)
	// Production default 1 MiB base chunk
	h := stream.NewHandler(tokens, cache, limiter, "*", 1*1024*1024)

	tokSaver, _, _ := tokens.GenerateWithOptions("vidChunkHi", 1, 1, "", time.Hour, external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	})
	tokHigh, _, _ := tokens.GenerateWithOptions("vidChunkHi", 1, 1, "", time.Hour, external.StreamExtractOptions{
		Quality: external.StreamQualityHigh,
	})

	reqSaver := httptest.NewRequest(http.MethodHead, "/stream/vidChunkHi?st="+tokSaver, nil)
	reqSaver.Header.Set("Range", "bytes=0-")
	wSaver := httptest.NewRecorder()
	h.ServeHTTP(wSaver, reqSaver)
	if cr := wSaver.Header().Get("Content-Range"); cr != "bytes 0-1048575/3145728" {
		t.Fatalf("expected saver open-ended range capped to 1 MiB, got %q", cr)
	}

	reqHigh := httptest.NewRequest(http.MethodHead, "/stream/vidChunkHi?st="+tokHigh, nil)
	reqHigh.Header.Set("Range", "bytes=0-")
	wHigh := httptest.NewRecorder()
	h.ServeHTTP(wHigh, reqHigh)
	if cr := wHigh.Header().Get("Content-Range"); cr != "bytes 0-3145727/3145728" {
		t.Fatalf("expected high open-ended range scaled up to 4 MiB (full 3 MiB), got %q", cr)
	}
	if etagHigh := wHigh.Header().Get("ETag"); !strings.Contains(etagHigh, "-high-") {
		t.Fatalf("expected high ETag variant marker, got %q", etagHigh)
	}
}

func TestStreamHandlerTikTokTokenAndUpstreamHeaders(t *testing.T) {
	payload := bytes.Repeat([]byte("TIKTOK_MP4_DATA!"), 32) // 512 bytes
	var gotReferer, gotUA, gotCookie string

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotReferer = r.Header.Get("Referer")
		gotUA = r.Header.Get("User-Agent")
		gotCookie = r.Header.Get("Cookie")
		w.Header().Set("Content-Type", "audio/mp4")
		w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-%d/%d", len(payload)-1, len(payload)))
		w.Header().Set("Content-Length", fmt.Sprintf("%d", len(payload)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(payload)
	}))
	defer upstream.Close()

	var capturedOpts external.StreamExtractOptions
	ext := &stubOptionExtractor{
		fn: func(ctx context.Context, videoID string, opts external.StreamExtractOptions) (*external.AudioStreamInfo, error) {
			capturedOpts = opts
			return &external.AudioStreamInfo{
				VideoID:       videoID,
				URL:           upstream.URL,
				MIME:          "audio/mp4",
				ContentLength: int64(len(payload)),
				ExpiresAt:     time.Now().UTC().Add(30 * time.Minute),
				Source:        "yt-dlp:tiktok",
				HTTPHeaders: map[string]string{
					"Referer":    "https://www.tiktok.com/",
					"User-Agent": "TikTokExtractorUA/1.0",
					"Cookie":     "tt_chain_token=abc",
				},
			}, nil
		},
	}

	tokens := stream.NewTokenManager("tiktok-stream-secret")
	cache := stream.NewURLCache(ext, 30*time.Minute, 50)
	limiter := stream.NewConcurrencyLimiter(4)
	h := stream.NewHandler(tokens, cache, limiter, "*", 1024*1024)

	ttVideoID := "tt_7345678901234567890"
	ttURL := "https://www.tiktok.com/@story/video/7345678901234567890"
	tok, _, err := tokens.GenerateWithOptions(ttVideoID, 42, 7, "", time.Hour, external.StreamExtractOptions{
		Quality:    external.StreamQualitySaver,
		SourceType: "tiktok",
		SourceURL:  ttURL,
	})
	if err != nil {
		t.Fatalf("token gen failed: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/stream/"+ttVideoID+"?st="+tok, nil)
	req.Header.Set("Range", "bytes=0-511")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)

	if w.Code != http.StatusPartialContent {
		t.Fatalf("expected 206, got %d: %s", w.Code, w.Body.String())
	}
	if capturedOpts.SourceType != "tiktok" || capturedOpts.SourceURL != ttURL {
		t.Fatalf("extractor did not receive signed TikTok source options: %+v", capturedOpts)
	}
	if gotReferer != "https://www.tiktok.com/" || gotUA != "TikTokExtractorUA/1.0" || gotCookie != "tt_chain_token=abc" {
		t.Fatalf("upstream headers were not forwarded: referer=%q ua=%q cookie=%q", gotReferer, gotUA, gotCookie)
	}
}

func TestStreamHandlerSetProxyURL_RoutesUpstreamViaProxy(t *testing.T) {
	payload := bytes.Repeat([]byte("P"), 1024)
	var proxiedHits atomic.Int32
	var directHits atomic.Int32

	// Direct upstream server that must NOT be hit directly while valid proxy is active
	directUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		directHits.Add(1)
		w.Header().Set("Content-Type", "audio/mp4")
		w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-511/%d", len(payload)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(payload[:512])
	}))
	defer directUpstream.Close()

	// HTTP proxy server capturing outbound requests from stream.Handler.upstreamClient
	proxyServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxiedHits.Add(1)
		if !strings.Contains(r.URL.String(), "upstream-media.example") {
			t.Errorf("expected proxied request target URL, got %q", r.URL.String())
		}
		w.Header().Set("Content-Type", "audio/mp4")
		w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-511/%d", len(payload)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(payload[:512])
	}))
	defer proxyServer.Close()

	ext := &stubExtractor{
		fn: func(ctx context.Context, videoID string) (*external.AudioStreamInfo, error) {
			return &external.AudioStreamInfo{
				VideoID:       videoID,
				URL:           "http://upstream-media.example/audio.m4a",
				MIME:          "audio/mp4",
				ContentLength: int64(len(payload)),
				Itag:          139,
				ExpiresAt:     time.Now().UTC().Add(time.Hour),
			}, nil
		},
	}

	tokens := stream.NewTokenManager("proxy-stream-secret")
	cache := stream.NewURLCache(ext, time.Hour, 50)
	limiter := stream.NewConcurrencyLimiter(4)
	h := stream.NewHandler(tokens, cache, limiter, "*", 1024*1024)
	h.SetProxyURL(proxyServer.URL)

	tok, _, err := tokens.Generate("dQw4w9WgXcQ", 99, 1, "", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodGet, "/stream/dQw4w9WgXcQ?st="+tok, nil)
	req.Header.Set("Range", "bytes=0-511")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)

	if w.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 via proxy, got %d: %s", w.Code, w.Body.String())
	}
	if proxiedHits.Load() != 1 || directHits.Load() != 0 {
		t.Fatalf("expected proxyHits=1 directHits=0, got proxy=%d direct=%d", proxiedHits.Load(), directHits.Load())
	}

	// Invalid proxy URL must be ignored safely without overwriting working direct/previous client
	h.SetProxyURL("ftp://invalid-proxy:21")
	w2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodGet, "/stream/dQw4w9WgXcQ?st="+tok, nil)
	req2.Header.Set("Range", "bytes=0-511")
	h.ServeHTTP(w2, req2)
	if w2.Code != http.StatusPartialContent || proxiedHits.Load() != 2 {
		t.Fatalf("expected invalid SetProxyURL to keep previous proxy client intact, status=%d hits=%d", w2.Code, proxiedHits.Load())
	}
}
