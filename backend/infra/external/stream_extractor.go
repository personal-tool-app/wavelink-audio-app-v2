package external

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"audio-app-backend/config"
	"audio-app-backend/core/domain"
	"audio-app-backend/core/logic"
)

var (
	validVideoIDPattern       = regexp.MustCompile(`^[A-Za-z0-9_-]{6,20}$`)
	validTikTokVideoIDPattern = regexp.MustCompile(`^tt_[0-9]{10,25}$`)
)

// AudioStreamInfo holds the resolved direct CDN audio stream metadata for a video.
type AudioStreamInfo struct {
	VideoID          string
	URL              string
	MIME             string
	ContentLength    int64
	ApproxDurationMs int64
	Itag             int
	Bitrate          int
	ExpiresAt        time.Time
	Source           string
	HTTPHeaders      map[string]string
}

const (
	StreamQualitySaver    = "saver"
	StreamQualityStandard = "standard"
	StreamQualityHigh     = "high"

	defaultStandardAudioFormat = config.DefaultStandardAudioFormat
	defaultHighAudioFormat     = config.DefaultHighAudioFormat
	defaultHighM4AFormat       = config.DefaultHighM4AFormat
	defaultSaverAudioFormat    = config.DefaultSaverAudioFormat
	defaultSaverM4AFormat      = config.DefaultSaverM4AFormat
)

// IsHLSManifestStream reports whether a resolved URL or yt-dlp protocol is an HLS (.m3u8) playlist,
// which cannot be proxied as a single byte-range audio file for HTML5 <audio>.
func IsHLSManifestStream(rawURL, protocol string) bool {
	lowerProto := strings.ToLower(strings.TrimSpace(protocol))
	if strings.Contains(lowerProto, "m3u8") {
		return true
	}
	lowerURL := strings.ToLower(strings.TrimSpace(rawURL))
	return strings.Contains(lowerURL, ".m3u8") || strings.Contains(lowerURL, "manifest.googlevideo.com")
}

// StreamExtractOptions controls bitrate/format/source preferences when resolving an upstream audio URL.
type StreamExtractOptions struct {
	Quality    string
	RequireM4A bool
	SourceType string
	SourceURL  string
}

// IsTikTokStream reports whether extraction targets a TikTok audio/video source.
func IsTikTokStream(videoID string, opts StreamExtractOptions) bool {
	if strings.EqualFold(strings.TrimSpace(opts.SourceType), domain.SourceTypeTikTok) {
		return true
	}
	return validTikTokVideoIDPattern.MatchString(strings.TrimSpace(videoID))
}

// NormalizeStreamQuality normalizes an arbitrary quality value to saver, standard, or high.
func NormalizeStreamQuality(raw string) string {
	return config.NormalizeQualityEnv(raw)
}

// CacheVariantKey returns a deterministic cache key suffix for these extraction options.
func (o StreamExtractOptions) CacheVariantKey() string {
	q := NormalizeStreamQuality(o.Quality)
	if o.RequireM4A {
		return q + ":m4a"
	}
	return q
}

// StreamExtractor extracts a playable direct audio stream URL from a YouTube video ID.
type StreamExtractor interface {
	Extract(ctx context.Context, videoID string) (*AudioStreamInfo, error)
}

// OptionStreamExtractor extends StreamExtractor with quality and container constraints.
type OptionStreamExtractor interface {
	StreamExtractor
	ExtractWithOptions(ctx context.Context, videoID string, opts StreamExtractOptions) (*AudioStreamInfo, error)
}

// ValidateVideoID ensures the video ID matches YouTube or TikTok's safe character set to prevent CLI or path injection.
func ValidateVideoID(videoID string) bool {
	trimmed := strings.TrimSpace(videoID)
	if strings.HasPrefix(trimmed, "tt_") {
		return validTikTokVideoIDPattern.MatchString(trimmed)
	}
	return validVideoIDPattern.MatchString(trimmed)
}

// ParseClenFromURL reads the byte content length from googlevideo's `clen` query parameter.
func ParseClenFromURL(rawURL string) int64 {
	u, err := url.Parse(rawURL)
	if err != nil {
		return 0
	}
	clenStr := u.Query().Get("clen")
	if clenStr == "" {
		return 0
	}
	val, err := strconv.ParseInt(clenStr, 10, 64)
	if err != nil || val < 0 {
		return 0
	}
	return val
}

// ParseExpireFromURL reads the expiration unix timestamp from googlevideo's `expire` query parameter.
func ParseExpireFromURL(rawURL string) time.Time {
	u, err := url.Parse(rawURL)
	if err != nil {
		return time.Time{}
	}
	expStr := u.Query().Get("expire")
	if expStr == "" {
		return time.Time{}
	}
	sec, err := strconv.ParseInt(expStr, 10, 64)
	if err != nil || sec <= 0 {
		return time.Time{}
	}
	return time.Unix(sec, 0).UTC()
}

// NormalizeAudioMIME maps raw mimeType or file extension into a browser-compatible Content-Type.
func NormalizeAudioMIME(rawMIME, ext string) string {
	lower := strings.ToLower(strings.TrimSpace(rawMIME))
	if idx := strings.Index(lower, ";"); idx != -1 {
		lower = strings.TrimSpace(lower[:idx])
	}
	if strings.HasPrefix(lower, "audio/") {
		if lower == "audio/m4a" || lower == "audio/x-m4a" {
			return "audio/mp4"
		}
		return lower
	}

	switch strings.ToLower(strings.TrimSpace(ext)) {
	case "m4a", "mp4", "aac":
		return "audio/mp4"
	case "webm":
		return "audio/webm"
	case "opus", "ogg":
		return "audio/ogg"
	case "mp3":
		return "audio/mpeg"
	default:
		return "audio/mp4"
	}
}

func computeEffectiveExpiry(rawURL string, ttl time.Duration) time.Time {
	if ttl <= 0 {
		ttl = 210 * time.Minute
	}
	now := time.Now().UTC()
	exp := now.Add(ttl)
	if urlExp := ParseExpireFromURL(rawURL); !urlExp.IsZero() {
		safeURL := urlExp.Add(-15 * time.Minute)
		if safeURL.Before(exp) {
			exp = safeURL
		}
	}
	if !exp.After(now) {
		return now.Add(5 * time.Minute)
	}
	return exp
}

// YtDlpExtractor uses the yt-dlp CLI binary with bounded concurrency to extract direct audio URLs.
type YtDlpExtractor struct {
	Path           string
	CookiesFile    string
	PotProviderURL string
	ProxyURL       string
	JSRuntimes     string
	Format         string
	HighFormat     string
	HighM4AFormat  string
	SaverFormat    string
	SaverM4AFormat string
	DefaultQuality string
	Timeout        time.Duration
	URLTTL         time.Duration
	sem            chan struct{}
}

// NewYtDlpExtractor builds a YtDlpExtractor with concurrency semaphore.
func NewYtDlpExtractor(path, cookiesFile, format string, maxConcurrent int, urlTTL time.Duration) *YtDlpExtractor {
	if strings.TrimSpace(path) == "" {
		path = "yt-dlp"
	}
	if strings.TrimSpace(format) == "" {
		format = defaultStandardAudioFormat
	}
	if maxConcurrent <= 0 {
		maxConcurrent = 2
	}
	if urlTTL <= 0 {
		urlTTL = 210 * time.Minute
	}
	return &YtDlpExtractor{
		Path:           path,
		CookiesFile:    strings.TrimSpace(cookiesFile),
		Format:         format,
		HighFormat:     defaultHighAudioFormat,
		HighM4AFormat:  defaultHighM4AFormat,
		SaverFormat:    defaultSaverAudioFormat,
		SaverM4AFormat: defaultSaverM4AFormat,
		DefaultQuality: StreamQualitySaver,
		Timeout:        25 * time.Second,
		URLTTL:         urlTTL,
		sem:            make(chan struct{}, maxConcurrent),
	}
}

func firstNonEmptyFormat(custom, fallback string) string {
	if trimmed := strings.TrimSpace(custom); trimmed != "" {
		return trimmed
	}
	return fallback
}

func (e *YtDlpExtractor) formatForOptions(opts StreamExtractOptions) string {
	q := opts.Quality
	if strings.TrimSpace(q) == "" {
		q = e.DefaultQuality
	}
	switch NormalizeStreamQuality(q) {
	case StreamQualityHigh:
		if opts.RequireM4A {
			return firstNonEmptyFormat(e.HighM4AFormat, defaultHighM4AFormat)
		}
		return firstNonEmptyFormat(e.HighFormat, defaultHighAudioFormat)
	case StreamQualityStandard:
		return firstNonEmptyFormat(e.Format, defaultStandardAudioFormat)
	default:
		if opts.RequireM4A {
			return firstNonEmptyFormat(e.SaverM4AFormat, defaultSaverM4AFormat)
		}
		return firstNonEmptyFormat(e.SaverFormat, defaultSaverAudioFormat)
	}
}

func (e *YtDlpExtractor) IsAvailable() bool {
	_, err := exec.LookPath(e.Path)
	return err == nil
}

func (e *YtDlpExtractor) effectiveJSRuntimes() string {
	if custom := strings.TrimSpace(e.JSRuntimes); custom != "" {
		return custom
	}
	if _, err := exec.LookPath("deno"); err == nil {
		return ""
	}
	if _, err := exec.LookPath("node"); err == nil {
		return "node"
	}
	return ""
}

func (e *YtDlpExtractor) effectivePotProviderURL() string {
	raw := strings.TrimRight(strings.TrimSpace(e.PotProviderURL), "/")
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	return raw
}

func (e *YtDlpExtractor) effectiveProxyURL() string {
	parsed, err := ParseProxyURL(e.ProxyURL)
	if err != nil || parsed == nil {
		return ""
	}
	return parsed.String()
}

type ytDlpJSON struct {
	URL            string            `json:"url"`
	Ext            string            `json:"ext"`
	Protocol       string            `json:"protocol"`
	Filesize       int64             `json:"filesize"`
	FilesizeApprox int64             `json:"filesize_approx"`
	Duration       float64           `json:"duration"`
	FormatID       string            `json:"format_id"`
	ABR            float64           `json:"abr"`
	HTTPHeaders    map[string]string `json:"http_headers"`
}

const defaultTikTokAudioFormat = "bestaudio[ext=m4a]/bestaudio/best[ext=mp4][vcodec^=avc]/best[ext=mp4]/best"

func filterSafeUpstreamHeaders(raw map[string]string) map[string]string {
	if len(raw) == 0 {
		return nil
	}
	allowed := map[string]string{
		"user-agent":      "User-Agent",
		"referer":         "Referer",
		"origin":          "Origin",
		"cookie":          "Cookie",
		"accept":          "Accept",
		"accept-language": "Accept-Language",
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		val := strings.TrimSpace(v)
		if val == "" || strings.ContainsAny(val, "\r\n") {
			continue
		}
		if canonical, ok := allowed[strings.ToLower(strings.TrimSpace(k))]; ok {
			out[canonical] = val
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func resolveTargetURLForExtraction(videoID string, opts StreamExtractOptions) (string, bool, error) {
	if IsTikTokStream(videoID, opts) {
		if candidate := strings.TrimSpace(opts.SourceURL); candidate != "" {
			if !logic.IsAllowedTikTokURL(candidate) {
				return "", true, fmt.Errorf("disallowed TikTok source URL: %q", candidate)
			}
			return candidate, true, nil
		}
		if digits, ok := logic.ExtractTikTokNumericID(videoID); ok {
			return "https://www.tiktok.com/video/" + digits, true, nil
		}
		return "", true, fmt.Errorf("invalid TikTok video ID: %q", videoID)
	}
	return "https://www.youtube.com/watch?v=" + videoID, false, nil
}

// PrepareWritableCookiesFile copies a configured cookies.txt (which may sit on a read-only Docker mount)
// into a private writable temp file so yt-dlp's exit-time save_cookies() never fails with EROFS
// or races across concurrent extractions.
func PrepareWritableCookiesFile(sourcePath string) (string, func(), error) {
	trimmed := strings.TrimSpace(sourcePath)
	if trimmed == "" {
		return "", func() {}, nil
	}
	data, err := os.ReadFile(trimmed)
	if err != nil {
		return "", func() {}, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return "", func() {}, nil
	}
	tmp, err := os.CreateTemp("", "wavelink-ytdlp-cookies-*.txt")
	if err != nil {
		return "", func() {}, err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return "", func() {}, err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", func() {}, err
	}
	return tmpPath, func() { _ = os.Remove(tmpPath) }, nil
}

func (e *YtDlpExtractor) Extract(ctx context.Context, videoID string) (*AudioStreamInfo, error) {
	return e.ExtractWithOptions(ctx, videoID, StreamExtractOptions{Quality: e.DefaultQuality})
}

func (e *YtDlpExtractor) ExtractWithOptions(ctx context.Context, videoID string, opts StreamExtractOptions) (*AudioStreamInfo, error) {
	trimmed := strings.TrimSpace(videoID)
	if !ValidateVideoID(trimmed) {
		return nil, fmt.Errorf("invalid video ID: %q", videoID)
	}
	if !e.IsAvailable() {
		return nil, fmt.Errorf("yt-dlp binary not found at %q", e.Path)
	}

	select {
	case e.sem <- struct{}{}:
		defer func() { <-e.sem }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}

	cmdCtx, cancel := context.WithTimeout(ctx, e.Timeout)
	defer cancel()

	targetURL, isTikTok, err := resolveTargetURLForExtraction(trimmed, opts)
	if err != nil {
		return nil, err
	}

	formatExpr := e.formatForOptions(opts)
	if isTikTok {
		formatExpr = defaultTikTokAudioFormat
	}
	args := []string{
		"--no-playlist",
		"--no-warnings",
		"--no-check-certificates",
		"-j",
		"-f", formatExpr,
	}
	if !isTikTok {
		if jsRuntime := e.effectiveJSRuntimes(); jsRuntime != "" {
			args = append(args, "--js-runtimes", jsRuntime)
		}
		if potURL := e.effectivePotProviderURL(); potURL != "" {
			args = append(args, "--extractor-args", "youtubepot-bgutilhttp:base_url="+potURL)
		}
	}
	if proxyURL := e.effectiveProxyURL(); proxyURL != "" {
		args = append(args, "--proxy", proxyURL)
	}
	if e.CookiesFile != "" {
		tempCookies, cleanupCookies, cookieErr := PrepareWritableCookiesFile(e.CookiesFile)
		if cookieErr != nil {
			if !os.IsNotExist(cookieErr) {
				return nil, fmt.Errorf("failed to prepare cookies file %q: %w", e.CookiesFile, cookieErr)
			}
		} else if tempCookies != "" {
			defer cleanupCookies()
			args = append(args, "--cookies", tempCookies)
		}
	}
	args = append(args, "--", targetURL)

	cmd := exec.CommandContext(cmdCtx, e.Path, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		errMsg := strings.TrimSpace(stderr.String())
		if errMsg == "" {
			errMsg = err.Error()
		}
		return nil, fmt.Errorf("yt-dlp failed: %s", errMsg)
	}

	var parsed ytDlpJSON
	if err := json.Unmarshal(stdout.Bytes(), &parsed); err != nil {
		return nil, fmt.Errorf("yt-dlp invalid JSON: %w", err)
	}
	if strings.TrimSpace(parsed.URL) == "" {
		return nil, errors.New("yt-dlp returned empty stream URL")
	}
	if IsHLSManifestStream(parsed.URL, parsed.Protocol) {
		return nil, fmt.Errorf("yt-dlp returned incompatible HLS manifest stream (%s)", parsed.Protocol)
	}

	contentLen := parsed.Filesize
	if contentLen <= 0 {
		contentLen = parsed.FilesizeApprox
	}
	if contentLen <= 0 {
		contentLen = ParseClenFromURL(parsed.URL)
	}
	itag, _ := strconv.Atoi(parsed.FormatID)

	effectiveTTL := e.URLTTL
	if isTikTok && (effectiveTTL <= 0 || effectiveTTL > 30*time.Minute) {
		effectiveTTL = 30 * time.Minute
	}
	sourceLabel := "yt-dlp"
	if isTikTok {
		sourceLabel = "yt-dlp:tiktok"
	}

	return &AudioStreamInfo{
		VideoID:          trimmed,
		URL:              parsed.URL,
		MIME:             NormalizeAudioMIME("", parsed.Ext),
		ContentLength:    contentLen,
		ApproxDurationMs: int64(parsed.Duration * 1000),
		Itag:             itag,
		Bitrate:          int(parsed.ABR * 1000),
		ExpiresAt:        computeEffectiveExpiry(parsed.URL, effectiveTTL),
		Source:           sourceLabel,
		HTTPHeaders:      filterSafeUpstreamHeaders(parsed.HTTPHeaders),
	}, nil
}

// InnertubeStreamExtractor extracts direct audio stream URLs via YouTube Innertube player API.
type InnertubeStreamExtractor struct {
	Client   *http.Client
	URLTTL   time.Duration
	Endpoint string
}

// NewInnertubeStreamExtractor creates an Innertube fallback extractor.
func NewInnertubeStreamExtractor(urlTTL time.Duration) *InnertubeStreamExtractor {
	return NewInnertubeStreamExtractorWithProxy(urlTTL, "")
}

// NewInnertubeStreamExtractorWithProxy creates an Innertube fallback extractor routed through an optional proxy.
func NewInnertubeStreamExtractorWithProxy(urlTTL time.Duration, rawProxy string) *InnertubeStreamExtractor {
	if urlTTL <= 0 {
		urlTTL = 210 * time.Minute
	}
	return &InnertubeStreamExtractor{
		Client:   NewProxyHTTPClient(rawProxy, 8*time.Second),
		URLTTL:   urlTTL,
		Endpoint: "https://www.youtube.com/youtubei/v1/player",
	}
}

// InnertubeAdaptiveFormat mirrors the audio format entry returned by YouTube's Innertube API.
type InnertubeAdaptiveFormat struct {
	Itag             int    `json:"itag"`
	URL              string `json:"url"`
	MimeType         string `json:"mimeType"`
	Bitrate          int    `json:"bitrate"`
	ContentLength    string `json:"contentLength"`
	ApproxDurationMs string `json:"approxDurationMs"`
	AudioQuality     string `json:"audioQuality"`
}

type innertubeStreamingResp struct {
	PlayabilityStatus struct {
		Status string `json:"status"`
		Reason string `json:"reason"`
	} `json:"playabilityStatus"`
	StreamingData struct {
		ExpiresInSeconds string                    `json:"expiresInSeconds"`
		AdaptiveFormats  []InnertubeAdaptiveFormat `json:"adaptiveFormats"`
	} `json:"streamingData"`
}

// SelectInnertubeAudioFormat picks the optimal adaptive audio stream according to quality/container options.
func SelectInnertubeAudioFormat(
	formats []InnertubeAdaptiveFormat,
	videoID string,
	clientName string,
	urlTTL time.Duration,
	opts StreamExtractOptions,
) *AudioStreamInfo {
	quality := NormalizeStreamQuality(opts.Quality)
	trimmed := strings.TrimSpace(videoID)

	var standardMP4 *AudioStreamInfo
	var standardAny *AudioStreamInfo
	var highMP4 *AudioStreamInfo
	var highAny *AudioStreamInfo
	highAnyScore := -1
	var saverMP4 *AudioStreamInfo
	var saverAny *AudioStreamInfo
	var saverFallbackMP4 *AudioStreamInfo
	var lowestAny *AudioStreamInfo

	for _, f := range formats {
		if strings.TrimSpace(f.URL) == "" || !strings.HasPrefix(strings.ToLower(f.MimeType), "audio/") || IsHLSManifestStream(f.URL, "") {
			continue
		}
		clen, _ := strconv.ParseInt(f.ContentLength, 10, 64)
		if clen <= 0 {
			clen = ParseClenFromURL(f.URL)
		}
		durMs, _ := strconv.ParseInt(f.ApproxDurationMs, 10, 64)
		mime := NormalizeAudioMIME(f.MimeType, "")

		candidate := &AudioStreamInfo{
			VideoID:          trimmed,
			URL:              f.URL,
			MIME:             mime,
			ContentLength:    clen,
			ApproxDurationMs: durMs,
			Itag:             f.Itag,
			Bitrate:          f.Bitrate,
			ExpiresAt:        computeEffectiveExpiry(f.URL, urlTTL),
			Source:           "innertube:" + clientName,
		}

		if mime == "audio/mp4" {
			// Standard: prefer itag 140 (~128kbps AAC) or highest bitrate mp4 audio
			if standardMP4 == nil || f.Itag == 140 || (standardMP4.Itag != 140 && f.Bitrate > standardMP4.Bitrate) {
				standardMP4 = candidate
			}
			// High M4A (iOS): prefer highest bitrate mp4 audio (e.g. itag 141 256kbps -> 140 128kbps)
			if highMP4 == nil || f.Bitrate > highMP4.Bitrate {
				highMP4 = candidate
			}
			// Saver MP4: prefer itag 139 (~48kbps HE-AAC) or <= 85kbps MP4
			if f.Itag == 139 || (f.Bitrate > 0 && f.Bitrate <= 85000) {
				if saverMP4 == nil || f.Itag == 139 || (saverMP4.Itag != 139 && f.Bitrate < saverMP4.Bitrate) {
					saverMP4 = candidate
				}
			}
			// Fallback MP4 if no <= 85kbps MP4 exists: prefer itag 140 or lowest >= 32kbps
			if saverFallbackMP4 == nil || f.Itag == 140 || (saverFallbackMP4.Itag != 140 && f.Bitrate > 0 && (saverFallbackMP4.Bitrate <= 0 || f.Bitrate < saverFallbackMP4.Bitrate)) {
				saverFallbackMP4 = candidate
			}
		}

		if standardAny == nil || f.Bitrate > standardAny.Bitrate {
			standardAny = candidate
		}

		score := f.Bitrate
		if f.Bitrate >= 175000 {
			score += 100000
		} else if mime == "audio/webm" && f.Bitrate >= 110000 {
			score += 30000
		}
		if highAny == nil || score > highAnyScore {
			highAny = candidate
			highAnyScore = score
		}

		if f.Bitrate >= 32000 && f.Bitrate <= 85000 {
			if saverAny == nil || f.Bitrate < saverAny.Bitrate {
				saverAny = candidate
			}
		}

		if lowestAny == nil || (f.Bitrate >= 32000 && (lowestAny.Bitrate < 32000 || f.Bitrate < lowestAny.Bitrate)) {
			lowestAny = candidate
		}
	}

	if quality == StreamQualityHigh {
		if opts.RequireM4A {
			if highMP4 != nil {
				return highMP4
			}
			if standardMP4 != nil {
				return standardMP4
			}
			return highAny
		}
		if highAny != nil {
			return highAny
		}
		return standardAny
	}

	if quality == StreamQualityStandard {
		if standardMP4 != nil {
			return standardMP4
		}
		return standardAny
	}

	// Saver mode selection
	if opts.RequireM4A {
		if saverMP4 != nil {
			return saverMP4
		}
		if saverFallbackMP4 != nil {
			return saverFallbackMP4
		}
		if saverAny != nil {
			return saverAny
		}
		return lowestAny
	}

	if saverMP4 != nil {
		return saverMP4
	}
	if saverAny != nil {
		return saverAny
	}
	if saverFallbackMP4 != nil {
		return saverFallbackMP4
	}
	return lowestAny
}

func (e *InnertubeStreamExtractor) Extract(ctx context.Context, videoID string) (*AudioStreamInfo, error) {
	return e.ExtractWithOptions(ctx, videoID, StreamExtractOptions{Quality: StreamQualitySaver})
}

func (e *InnertubeStreamExtractor) ExtractWithOptions(ctx context.Context, videoID string, opts StreamExtractOptions) (*AudioStreamInfo, error) {
	trimmed := strings.TrimSpace(videoID)
	if IsTikTokStream(trimmed, opts) {
		return nil, errors.New("innertube does not support TikTok streams")
	}
	if !ValidateVideoID(trimmed) {
		return nil, fmt.Errorf("invalid video ID: %q", videoID)
	}

	profiles := []struct {
		clientName    string
		clientVersion string
		androidSDKVer int
		userAgent     string
	}{
		{
			clientName:    "ANDROID",
			clientVersion: "19.29.37",
			androidSDKVer: 34,
			userAgent:     "com.google.android.youtube/19.29.37 (Linux; U; Android 14) gzip",
		},
		{
			clientName:    "IOS",
			clientVersion: "19.29.1",
			userAgent:     "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X)",
		},
		{
			clientName:    "TVHTML5",
			clientVersion: "7.20240724.13.00",
			userAgent:     "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/6.0 TV Safari/538.1",
		},
		{
			clientName:    "MWEB",
			clientVersion: "2.20240726.01.00",
			userAgent:     "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
		},
	}

	endpoint := e.Endpoint
	if endpoint == "" {
		endpoint = "https://www.youtube.com/youtubei/v1/player"
	}

	var lastErr error
	for _, p := range profiles {
		payload := innertubeClientPayload{VideoID: trimmed}
		payload.Context.Client.ClientName = p.clientName
		payload.Context.Client.ClientVersion = p.clientVersion
		payload.Context.Client.AndroidSdkVersion = p.androidSDKVer
		payload.Context.Client.Hl = "vi"
		payload.Context.Client.Gl = "VN"

		bodyBytes, err := json.Marshal(payload)
		if err != nil {
			lastErr = err
			continue
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", p.userAgent)

		resp, err := e.Client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode != http.StatusOK {
			lastErr = fmt.Errorf("innertube %s HTTP %d", p.clientName, resp.StatusCode)
			_ = resp.Body.Close()
			continue
		}

		var data innertubeStreamingResp
		err = json.NewDecoder(resp.Body).Decode(&data)
		_ = resp.Body.Close()
		if err != nil {
			lastErr = err
			continue
		}

		if data.PlayabilityStatus.Status != "" && data.PlayabilityStatus.Status != "OK" {
			lastErr = fmt.Errorf("innertube %s playability=%s (%s)", p.clientName, data.PlayabilityStatus.Status, data.PlayabilityStatus.Reason)
			continue
		}

		if selected := SelectInnertubeAudioFormat(data.StreamingData.AdaptiveFormats, trimmed, p.clientName, e.URLTTL, opts); selected != nil {
			return selected, nil
		}
		lastErr = fmt.Errorf("innertube %s: no direct audio formats available", p.clientName)
	}

	if lastErr == nil {
		lastErr = errors.New("innertube failed to extract audio stream")
	}
	return nil, lastErr
}

// MultiExtractor tries multiple StreamExtractor implementations in priority order.
type MultiExtractor struct {
	Extractors []StreamExtractor
}

func (m *MultiExtractor) Extract(ctx context.Context, videoID string) (*AudioStreamInfo, error) {
	return m.ExtractWithOptions(ctx, videoID, StreamExtractOptions{Quality: StreamQualitySaver})
}

func (m *MultiExtractor) ExtractWithOptions(ctx context.Context, videoID string, opts StreamExtractOptions) (*AudioStreamInfo, error) {
	var errs []string
	for _, ex := range m.Extractors {
		if ex == nil {
			continue
		}
		var info *AudioStreamInfo
		var err error
		if optEx, ok := ex.(OptionStreamExtractor); ok {
			info, err = optEx.ExtractWithOptions(ctx, videoID, opts)
		} else {
			info, err = ex.Extract(ctx, videoID)
		}
		if err == nil && info != nil && info.URL != "" {
			return info, nil
		}
		if err != nil {
			errs = append(errs, err.Error())
		}
	}
	if len(errs) == 0 {
		return nil, errors.New("no stream extractors configured")
	}
	return nil, fmt.Errorf("all extractors failed: %s", strings.Join(errs, "; "))
}

// NewDefaultStreamExtractor builds the standard yt-dlp primary + Innertube fallback extractor from Config.
func NewDefaultStreamExtractor(cfg *config.Config) StreamExtractor {
	ttl := time.Duration(cfg.StreamURLTTLMinutes) * time.Minute
	if ttl <= 0 {
		ttl = 210 * time.Minute
	}
	ytdlp := NewYtDlpExtractor(cfg.YtDlpPath, cfg.YtDlpCookiesFile, cfg.StreamAudioFormat, cfg.StreamMaxConcurrentExtract, ttl)
	ytdlp.PotProviderURL = strings.TrimSpace(cfg.YtDlpPotProviderURL)
	ytdlp.ProxyURL = strings.TrimSpace(cfg.YtDlpProxy)
	if strings.TrimSpace(cfg.StreamHighAudioFormat) != "" {
		ytdlp.HighFormat = strings.TrimSpace(cfg.StreamHighAudioFormat)
	}
	if strings.TrimSpace(cfg.StreamHighM4AFormat) != "" {
		ytdlp.HighM4AFormat = strings.TrimSpace(cfg.StreamHighM4AFormat)
	}
	if strings.TrimSpace(cfg.StreamSaverAudioFormat) != "" {
		ytdlp.SaverFormat = strings.TrimSpace(cfg.StreamSaverAudioFormat)
	}
	if strings.TrimSpace(cfg.StreamSaverM4AFormat) != "" {
		ytdlp.SaverM4AFormat = strings.TrimSpace(cfg.StreamSaverM4AFormat)
	}
	ytdlp.DefaultQuality = NormalizeStreamQuality(cfg.StreamDefaultQuality)
	return &MultiExtractor{
		Extractors: []StreamExtractor{
			ytdlp,
			NewInnertubeStreamExtractorWithProxy(ttl, cfg.YtDlpProxy),
		},
	}
}
