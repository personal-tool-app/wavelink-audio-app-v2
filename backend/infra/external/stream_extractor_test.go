package external_test

import (
	"context"
	"testing"
	"time"

	"audio-app-backend/config"
	"audio-app-backend/infra/external"
)

func TestSelectInnertubeAudioFormat_SaverVsStandard(t *testing.T) {
	formatsWith139 := []external.InnertubeAdaptiveFormat{
		{
			Itag:          140,
			URL:           "https://cdn.example/140.m4a",
			MimeType:      `audio/mp4; codecs="mp4a.40.2"`,
			Bitrate:       131000,
			ContentLength: "58000000",
		},
		{
			Itag:          139,
			URL:           "https://cdn.example/139.m4a",
			MimeType:      `audio/mp4; codecs="mp4a.40.5"`,
			Bitrate:       49000,
			ContentLength: "22000000",
		},
		{
			Itag:          251,
			URL:           "https://cdn.example/251.webm",
			MimeType:      `audio/webm; codecs="opus"`,
			Bitrate:       158000,
			ContentLength: "70000000",
		},
	}

	// Saver mode prefers itag 139 (~49kbps M4A)
	saverInfo := external.SelectInnertubeAudioFormat(formatsWith139, "vid123", "ANDROID", time.Hour, external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	})
	if saverInfo == nil || saverInfo.Itag != 139 {
		t.Fatalf("expected saver to select itag 139, got %+v", saverInfo)
	}

	// Standard mode prefers itag 140 (~131kbps M4A)
	stdInfo := external.SelectInnertubeAudioFormat(formatsWith139, "vid123", "ANDROID", time.Hour, external.StreamExtractOptions{
		Quality: external.StreamQualityStandard,
	})
	if stdInfo == nil || stdInfo.Itag != 140 {
		t.Fatalf("expected standard to select itag 140, got %+v", stdInfo)
	}

	// When itag 139 is missing, non-iOS saver picks low-bitrate Opus (249), while iOS (RequireM4A) falls back to itag 140
	formatsNo139 := []external.InnertubeAdaptiveFormat{
		{
			Itag:          140,
			URL:           "https://cdn.example/140.m4a",
			MimeType:      `audio/mp4; codecs="mp4a.40.2"`,
			Bitrate:       131000,
			ContentLength: "58000000",
		},
		{
			Itag:          249,
			URL:           "https://cdn.example/249.webm",
			MimeType:      `audio/webm; codecs="opus"`,
			Bitrate:       52000,
			ContentLength: "23000000",
		},
		{
			Itag:          251,
			URL:           "https://cdn.example/251.webm",
			MimeType:      `audio/webm; codecs="opus"`,
			Bitrate:       158000,
			ContentLength: "70000000",
		},
	}

	androidSaver := external.SelectInnertubeAudioFormat(formatsNo139, "vid123", "ANDROID", time.Hour, external.StreamExtractOptions{
		Quality:    external.StreamQualitySaver,
		RequireM4A: false,
	})
	if androidSaver == nil || androidSaver.Itag != 249 {
		t.Fatalf("expected non-M4A saver to select itag 249 Opus, got %+v", androidSaver)
	}

	iosSaver := external.SelectInnertubeAudioFormat(formatsNo139, "vid123", "IOS", time.Hour, external.StreamExtractOptions{
		Quality:    external.StreamQualitySaver,
		RequireM4A: true,
	})
	if iosSaver == nil || iosSaver.Itag != 140 || iosSaver.MIME != "audio/mp4" {
		t.Fatalf("expected RequireM4A saver fallback to select itag 140 audio/mp4, got %+v", iosSaver)
	}
}

type optionStubExtractor struct {
	lastOpts external.StreamExtractOptions
}

func (o *optionStubExtractor) Extract(ctx context.Context, videoID string) (*external.AudioStreamInfo, error) {
	return o.ExtractWithOptions(ctx, videoID, external.StreamExtractOptions{Quality: external.StreamQualitySaver})
}

func (o *optionStubExtractor) ExtractWithOptions(_ context.Context, videoID string, opts external.StreamExtractOptions) (*external.AudioStreamInfo, error) {
	o.lastOpts = opts
	return &external.AudioStreamInfo{
		VideoID: videoID,
		URL:     "https://cdn.example/" + opts.CacheVariantKey(),
		MIME:    "audio/mp4",
	}, nil
}

func TestMultiExtractor_ForwardsOptionsAndConfigDefaults(t *testing.T) {
	stub := &optionStubExtractor{}
	multi := &external.MultiExtractor{Extractors: []external.StreamExtractor{stub}}

	info, err := multi.ExtractWithOptions(context.Background(), "abcDEF123", external.StreamExtractOptions{
		Quality:    external.StreamQualitySaver,
		RequireM4A: true,
	})
	if err != nil {
		t.Fatalf("ExtractWithOptions failed: %v", err)
	}
	if stub.lastOpts.Quality != external.StreamQualitySaver || !stub.lastOpts.RequireM4A {
		t.Fatalf("expected forwarded options, got %+v", stub.lastOpts)
	}
	if info.URL != "https://cdn.example/saver:m4a" {
		t.Fatalf("unexpected URL: %s", info.URL)
	}

	cfg := config.Load()
	if cfg.StreamChunkSizeBytes != 1*1024*1024 {
		t.Fatalf("expected default StreamChunkSizeBytes=1MB, got %d", cfg.StreamChunkSizeBytes)
	}
	if cfg.StreamDefaultQuality != external.StreamQualitySaver {
		t.Fatalf("expected default StreamDefaultQuality=saver, got %s", cfg.StreamDefaultQuality)
	}
	for _, f := range []string{
		cfg.StreamAudioFormat,
		cfg.StreamHighAudioFormat,
		cfg.StreamHighM4AFormat,
		cfg.StreamSaverAudioFormat,
		cfg.StreamSaverM4AFormat,
	} {
		if !containsSubstring(f, "protocol!*=m3u8") {
			t.Fatalf("expected format selector %q to reject m3u8 playlists", f)
		}
	}

	if got := (external.StreamExtractOptions{Quality: external.StreamQualityHigh, RequireM4A: true}).CacheVariantKey(); got != "high:m4a" {
		t.Fatalf("expected high:m4a cache key, got %q", got)
	}
	if got := (external.StreamExtractOptions{Quality: external.StreamQualityStandard, RequireM4A: true}).CacheVariantKey(); got != "standard:m4a" {
		t.Fatalf("expected standard:m4a cache key, got %q", got)
	}
	if got := external.NormalizeStreamQuality("HIGH"); got != external.StreamQualityHigh {
		t.Fatalf("expected HIGH to normalize to high, got %q", got)
	}
}

func TestSelectInnertubeAudioFormat_HighQualityAndIOSM4A(t *testing.T) {
	formatsWith251 := []external.InnertubeAdaptiveFormat{
		{
			Itag:          140,
			URL:           "https://cdn.example/140.m4a",
			MimeType:      `audio/mp4; codecs="mp4a.40.2"`,
			Bitrate:       129500,
			ContentLength: "56000000",
		},
		{
			Itag:          251,
			URL:           "https://cdn.example/251.webm",
			MimeType:      `audio/webm; codecs="opus"`,
			Bitrate:       135000,
			ContentLength: "58000000",
		},
	}

	androidHigh := external.SelectInnertubeAudioFormat(formatsWith251, "vidHi1", "ANDROID", time.Hour, external.StreamExtractOptions{
		Quality: external.StreamQualityHigh,
	})
	if androidHigh == nil || androidHigh.Itag != 251 || androidHigh.MIME != "audio/webm" {
		t.Fatalf("expected high quality on non-iOS to prefer Opus itag 251, got %+v", androidHigh)
	}

	iosHigh := external.SelectInnertubeAudioFormat(formatsWith251, "vidHi1", "IOS", time.Hour, external.StreamExtractOptions{
		Quality:    external.StreamQualityHigh,
		RequireM4A: true,
	})
	if iosHigh == nil || iosHigh.Itag != 140 || iosHigh.MIME != "audio/mp4" {
		t.Fatalf("expected high quality on iOS (RequireM4A) to stay audio/mp4 itag 140, got %+v", iosHigh)
	}

	// If Premium 256kbps M4A (itag 141) is present, both Android and iOS pick 256kbps M4A
	formatsWith141 := append(formatsWith251, external.InnertubeAdaptiveFormat{
		Itag:          141,
		URL:           "https://cdn.example/141.m4a",
		MimeType:      `audio/mp4; codecs="mp4a.40.2"`,
		Bitrate:       256000,
		ContentLength: "110000000",
	})
	androidPremium := external.SelectInnertubeAudioFormat(formatsWith141, "vidHi2", "ANDROID", time.Hour, external.StreamExtractOptions{
		Quality: external.StreamQualityHigh,
	})
	if androidPremium == nil || androidPremium.Itag != 141 {
		t.Fatalf("expected 256kbps itag 141 to win high tier when available, got %+v", androidPremium)
	}
}

func containsSubstring(haystack, needle string) bool {
	return len(needle) == 0 || (len(haystack) >= len(needle) && func() bool {
		for i := 0; i <= len(haystack)-len(needle); i++ {
			if haystack[i:i+len(needle)] == needle {
				return true
			}
		}
		return false
	}())
}

func TestIsHLSManifestStreamAndInnertubeSkipsHLS(t *testing.T) {
	if !external.IsHLSManifestStream("https://manifest.googlevideo.com/api/manifest/hls_playlist/index.m3u8", "https") {
		t.Fatalf("expected manifest.googlevideo.com/.m3u8 URL to be detected as HLS")
	}
	if !external.IsHLSManifestStream("https://rr1.googlevideo.com/videoplayback?itag=233", "m3u8_native") {
		t.Fatalf("expected m3u8_native protocol to be detected as HLS")
	}
	if external.IsHLSManifestStream("https://rr1.googlevideo.com/videoplayback?itag=139&clen=1234", "https") {
		t.Fatalf("did not expect standard HTTPS DASH audio stream to be flagged as HLS")
	}

	// Innertube fallback should ignore an HLS URL even if labeled audio/mp4 and low bitrate
	formats := []external.InnertubeAdaptiveFormat{
		{
			Itag:          233,
			URL:           "https://manifest.googlevideo.com/api/manifest/hls_playlist/file/index.m3u8",
			MimeType:      `audio/mp4; codecs="mp4a.40.2"`,
			Bitrate:       48000,
			ContentLength: "0",
		},
		{
			Itag:          139,
			URL:           "https://cdn.example/139.m4a",
			MimeType:      `audio/mp4; codecs="mp4a.40.5"`,
			Bitrate:       49000,
			ContentLength: "22000000",
		},
	}
	selected := external.SelectInnertubeAudioFormat(formats, "vidHLS1", "IOS", time.Hour, external.StreamExtractOptions{
		Quality:    external.StreamQualitySaver,
		RequireM4A: true,
	})
	if selected == nil || selected.Itag != 139 {
		t.Fatalf("expected HLS itag 233 to be skipped in favor of direct HTTPS itag 139, got %+v", selected)
	}
}

func TestTikTokValidationAndInnertubeSkip(t *testing.T) {
	if !external.ValidateVideoID("tt_7345678901234567890") {
		t.Fatalf("expected prefixed TikTok video ID to be accepted by ValidateVideoID")
	}
	if external.ValidateVideoID("tt_abc123") {
		t.Fatalf("expected non-numeric TikTok video ID to be rejected")
	}
	if !external.IsTikTokStream("tt_7345678901234567890", external.StreamExtractOptions{}) {
		t.Fatalf("expected tt_ prefixed ID to be recognized as TikTok stream")
	}

	innertube := external.NewInnertubeStreamExtractor(time.Hour)
	_, err := innertube.ExtractWithOptions(context.Background(), "tt_7345678901234567890", external.StreamExtractOptions{
		SourceType: "tiktok",
		SourceURL:  "https://www.tiktok.com/@a/video/7345678901234567890",
	})
	if err == nil {
		t.Fatalf("expected InnertubeStreamExtractor to skip TikTok stream with error")
	}
}
