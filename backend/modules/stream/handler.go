package stream

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"audio-app-backend/infra/external"
	"audio-app-backend/server/middleware"
)

const defaultUpstreamUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

// Handler streams YouTube audio bytes directly via HTTP Range requests without disk storage or transcoding.
type Handler struct {
	tokens         *TokenManager
	cache          *URLCache
	limiter        *ConcurrencyLimiter
	allowedOrigins string
	maxChunkBytes  int64
	defaultQuality string
	upstreamClient *http.Client
	stats          *Stats
}

// NewHandler constructs a production-ready stream proxy Handler.
func NewHandler(
	tokens *TokenManager,
	cache *URLCache,
	limiter *ConcurrencyLimiter,
	allowedOrigins string,
	maxChunkBytes int64,
) *Handler {
	if maxChunkBytes <= 0 {
		maxChunkBytes = 1 * 1024 * 1024
	}
	transport := &http.Transport{
		ResponseHeaderTimeout: 15 * time.Second,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   32,
		IdleConnTimeout:       90 * time.Second,
	}
	return &Handler{
		tokens:         tokens,
		cache:          cache,
		limiter:        limiter,
		allowedOrigins: allowedOrigins,
		maxChunkBytes:  maxChunkBytes,
		defaultQuality: external.StreamQualitySaver,
		upstreamClient: &http.Client{
			Timeout:   0, // Never impose a total request timeout on long audio streams
			Transport: transport,
		},
		stats: &Stats{},
	}
}

// SetDefaultQuality sets the fallback stream quality when a token does not carry an explicit quality claim.
func (h *Handler) SetDefaultQuality(quality string) {
	h.defaultQuality = external.NormalizeStreamQuality(quality)
}

// SetUpstreamClient allows injecting a custom HTTP client (e.g., in tests).
func (h *Handler) SetUpstreamClient(client *http.Client) {
	if client != nil {
		h.upstreamClient = client
	}
}

// SetProxyURL routes upstream CDN audio fetches through the configured proxy so the CDN sees the same IP used during extraction.
func (h *Handler) SetProxyURL(rawProxy string) {
	trimmed := strings.TrimSpace(rawProxy)
	transport, err := external.NewProxyTransport(trimmed)
	if err != nil {
		slog.Warn("invalid stream upstream proxy URL; falling back to direct connection", "proxy", external.MaskProxyURL(trimmed), "error", err)
		return
	}
	h.upstreamClient = &http.Client{
		Timeout:   0, // Never impose a total request timeout on long audio streams
		Transport: transport,
	}
	if trimmed != "" {
		slog.Info("stream upstream proxy configured", "proxy", external.MaskProxyURL(trimmed))
	}
}

// Stats returns live atomic stream metrics.
func (h *Handler) Stats() *Stats {
	return h.stats
}

// HealthHandler reports stream proxy readiness and metrics.
func (h *Handler) HealthHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		h.writeCORSHeaders(w, r)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"status":       "healthy",
			"cachedUrls":   h.cache.Len(),
			"streamStats":  h.stats.Snapshot(),
			"timestampUtc": time.Now().UTC().Format(time.RFC3339),
		})
	}
}

func (h *Handler) writeCORSHeaders(w http.ResponseWriter, r *http.Request) {
	reqOrigin := r.Header.Get("Origin")
	allowed, allowAll := middleware.IsOriginAllowed(reqOrigin, h.allowedOrigins)
	hd := w.Header()
	if allowAll {
		hd.Set("Access-Control-Allow-Origin", "*")
	} else if allowed && reqOrigin != "" {
		hd.Set("Access-Control-Allow-Origin", reqOrigin)
		hd.Set("Access-Control-Allow-Credentials", "true")
		hd.Set("Vary", "Origin")
	}
	hd.Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
	hd.Set("Access-Control-Allow-Headers", "Range, If-Range, If-None-Match, Content-Type, Authorization, Origin, Accept")
	hd.Set("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag")
	hd.Set("Access-Control-Max-Age", "86400")
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.writeCORSHeaders(w, r)

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	videoID := strings.TrimPrefix(r.URL.Path, "/stream/")
	videoID = strings.Trim(videoID, "/")
	if !external.ValidateVideoID(videoID) {
		http.Error(w, "invalid video id", http.StatusBadRequest)
		return
	}

	claims, err := h.tokens.Verify(r.URL.Query().Get("st"), videoID)
	if err != nil {
		http.Error(w, "forbidden: "+err.Error(), http.StatusForbidden)
		return
	}

	release, ok := h.limiter.Acquire(claims.SubjectKey())
	if !ok {
		http.Error(w, "too many concurrent streams", http.StatusTooManyRequests)
		return
	}
	defer release()

	// Defense-in-depth: clear any server write deadline for long-lived audio transfers.
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})

	h.stats.TotalRequests.Add(1)
	h.stats.ActiveStreams.Add(1)
	defer h.stats.ActiveStreams.Add(-1)

	started := time.Now()
	extractOpts := claims.ExtractOptions(h.defaultQuality)
	info, cacheHit, err := h.cache.GetWithOptions(r.Context(), videoID, extractOpts)
	if err != nil {
		h.stats.ExtractErrors.Add(1)
		slog.Warn("stream extract failed", "videoId", videoID, "error", err)
		http.Error(w, "failed to resolve audio stream", http.StatusBadGateway)
		return
	}
	if cacheHit {
		h.stats.CacheHits.Add(1)
	} else {
		h.stats.CacheMisses.Add(1)
	}

	etag := buildStreamETag(videoID, extractOpts, info)
	rawRange := r.Header.Get("Range")

	if rawRange == "" && etagMatches(r.Header.Get("If-None-Match"), etag, true) {
		hd := w.Header()
		hd.Set("ETag", etag)
		hd.Set("Cache-Control", "private, max-age=3600")
		hd.Set("Accept-Ranges", "bytes")
		w.WriteHeader(http.StatusNotModified)
		return
	}
	effectiveRange := resolveRangeHeader(r, etag)
	chunkLimit := h.effectiveChunkBytes(extractOpts)

	rangeSpec, err := ParseAndCapRange(effectiveRange, info.ContentLength, chunkLimit)
	if err != nil {
		if errors.Is(err, ErrRangeNotSatisfiable) {
			if info.ContentLength > 0 {
				w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", info.ContentLength))
			}
			http.Error(w, "range not satisfiable", http.StatusRequestedRangeNotSatisfiable)
			return
		}
		http.Error(w, "invalid range header", http.StatusBadRequest)
		return
	}

	resp, err := h.doUpstream(r.Context(), r.Method, info, rangeSpec.UpstreamHeader)
	if err == nil && (resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusGone) {
		_ = resp.Body.Close()
		h.stats.Upstream403Count.Add(1)
		h.cache.Invalidate(videoID)

		info, _, err = h.cache.GetWithOptions(r.Context(), videoID, extractOpts)
		if err != nil {
			h.stats.ExtractErrors.Add(1)
			slog.Warn("stream re-extract after upstream 403/410 failed", "videoId", videoID, "error", err)
			http.Error(w, "stream URL expired and refresh failed", http.StatusBadGateway)
			return
		}
		etag = buildStreamETag(videoID, extractOpts, info)
		effectiveRange = resolveRangeHeader(r, etag)
		chunkLimit = h.effectiveChunkBytes(extractOpts)
		rangeSpec, err = ParseAndCapRange(effectiveRange, info.ContentLength, chunkLimit)
		if err != nil {
			http.Error(w, "invalid range after refresh", http.StatusBadRequest)
			return
		}
		resp, err = h.doUpstream(r.Context(), r.Method, info, rangeSpec.UpstreamHeader)
	}

	if err != nil {
		if !errors.Is(err, context.Canceled) {
			slog.Warn("stream upstream request error", "videoId", videoID, "error", err)
			http.Error(w, "upstream stream error", http.StatusBadGateway)
		}
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		slog.Warn("stream upstream status error", "videoId", videoID, "status", resp.StatusCode)
		http.Error(w, "upstream rejected stream", http.StatusBadGateway)
		return
	}

	hd := w.Header()
	mime := info.MIME
	if mime == "" {
		mime = "audio/mp4"
	}
	hd.Set("Content-Type", mime)
	hd.Set("Accept-Ranges", "bytes")
	hd.Set("Cache-Control", "private, max-age=3600")
	hd.Set("ETag", etag)
	hd.Set("X-Content-Type-Options", "nosniff")

	if cl := resp.Header.Get("Content-Length"); cl != "" {
		hd.Set("Content-Length", cl)
	} else if r.Method == http.MethodHead && info.ContentLength > 0 {
		hd.Set("Content-Length", strconv.FormatInt(info.ContentLength, 10))
	}
	if cr := resp.Header.Get("Content-Range"); cr != "" {
		hd.Set("Content-Range", cr)
	}

	w.WriteHeader(resp.StatusCode)

	if r.Method == http.MethodHead {
		return
	}

	buf := make([]byte, 64*1024)
	written, copyErr := io.CopyBuffer(w, resp.Body, buf)
	h.stats.BytesStreamed.Add(written)

	if copyErr != nil && !errors.Is(copyErr, context.Canceled) && !errors.Is(r.Context().Err(), context.Canceled) {
		slog.Debug("stream transfer ended with error",
			"videoId", videoID,
			"bytes", written,
			"durationMs", time.Since(started).Milliseconds(),
			"error", copyErr,
		)
	}
}

func (h *Handler) doUpstream(ctx context.Context, method string, info *external.AudioStreamInfo, rangeHeader string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, info.URL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", defaultUpstreamUserAgent)
	for k, v := range info.HTTPHeaders {
		if strings.TrimSpace(v) != "" {
			req.Header.Set(k, v)
		}
	}
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	return h.upstreamClient.Do(req)
}

func (h *Handler) effectiveChunkBytes(opts external.StreamExtractOptions) int64 {
	base := h.maxChunkBytes
	if base >= 64*1024 && external.NormalizeStreamQuality(opts.Quality) == external.StreamQualityHigh && base < 4*1024*1024 {
		return 4 * 1024 * 1024
	}
	return base
}

func resolveRangeHeader(r *http.Request, etag string) string {
	rawRange := r.Header.Get("Range")
	if rawRange != "" {
		if ifRange := strings.TrimSpace(r.Header.Get("If-Range")); ifRange != "" && !etagMatches(ifRange, etag, false) {
			// Validator mismatch (e.g. different itag/bitrate): restart safely from byte 0 (capped to maxChunkBytes).
			return ""
		}
	}
	return rawRange
}

func buildStreamETag(videoID string, opts external.StreamExtractOptions, info *external.AudioStreamInfo) string {
	var itag int
	var contentLen int64
	if info != nil {
		itag = info.Itag
		contentLen = info.ContentLength
	}
	return fmt.Sprintf(`"wl-%s-%s-%d-%d"`, videoID, opts.CacheVariantKey(), itag, contentLen)
}

func etagMatches(rawHeader, etag string, allowWeak bool) bool {
	trimmed := strings.TrimSpace(rawHeader)
	if trimmed == "" || etag == "" {
		return false
	}
	if allowWeak && trimmed == "*" {
		return true
	}
	for _, part := range strings.Split(trimmed, ",") {
		cand := strings.TrimSpace(part)
		if cand == "" {
			continue
		}
		if strings.HasPrefix(cand, "W/") {
			if !allowWeak {
				continue
			}
			cand = strings.TrimSpace(cand[2:])
		}
		if cand == etag {
			return true
		}
	}
	return false
}
