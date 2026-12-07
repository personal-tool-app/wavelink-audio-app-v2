package logic

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"audio-app-backend/core/domain"

	"github.com/samber/mo"
)

var (
	tiktokFullVideoRegex = regexp.MustCompile(`(?i)/(?:@[^/]+/)?video/(\d{10,25})`)
	tiktokMobileVRegex   = regexp.MustCompile(`(?i)/v/(\d{10,25})(?:\.html)?`)
	tiktokShortPathRegex = regexp.MustCompile(`(?i)^(?:/t)?/([A-Za-z0-9_-]{5,30})/?$`)
	tiktokPrefixedIDRe   = regexp.MustCompile(`^tt_(\d{10,25})$`)
	tiktokPhotoPathRegex = regexp.MustCompile(`(?i)/photo/\d+`)
)

// ParsedMediaSource represents a validated YouTube or TikTok URL/ID.
type ParsedMediaSource struct {
	SourceType           string // "youtube" or "tiktok"
	VideoID              string // YouTube 11-char ID, or "tt_<numericId>" (empty if NeedsRedirectResolve)
	RawID                string // Raw platform ID (11-char YT ID or TikTok numeric ID)
	CanonicalURL         string // Normalized safe URL to fetch/store
	NeedsRedirectResolve bool   // True for vt.tiktok.com / vm.tiktok.com / tiktok.com/t/... short links
}

// FormatTikTokVideoID formats a numeric TikTok video ID into the canonical prefixed storage ID.
func FormatTikTokVideoID(numericID string) string {
	trimmed := strings.TrimSpace(numericID)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "tt_") {
		return trimmed
	}
	return "tt_" + trimmed
}

// ExtractTikTokNumericID extracts the raw numeric ID from a "tt_<digits>" storage ID.
func ExtractTikTokNumericID(videoID string) (string, bool) {
	m := tiktokPrefixedIDRe.FindStringSubmatch(strings.TrimSpace(videoID))
	if len(m) != 2 {
		return "", false
	}
	return m[1], true
}

// IsAllowedTikTokHost checks if a hostname belongs strictly to official TikTok domains.
func IsAllowedTikTokHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	switch h {
	case "tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com":
		return true
	default:
		return false
	}
}

// IsAllowedTikTokURL validates that rawURL is a safe HTTP(S) URL pointing strictly to TikTok.
func IsAllowedTikTokURL(rawURL string) bool {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" || strings.HasPrefix(trimmed, "-") {
		return false
	}
	normalized := trimmed
	if !strings.HasPrefix(strings.ToLower(normalized), "http://") && !strings.HasPrefix(strings.ToLower(normalized), "https://") {
		normalized = "https://" + normalized
	}
	u, err := url.Parse(normalized)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	return IsAllowedTikTokHost(u.Hostname())
}

// ParseMediaURL detects and validates a YouTube or TikTok link/ID.
func ParseMediaURL(rawURL string) mo.Result[ParsedMediaSource] {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return mo.Err[ParsedMediaSource](errors.New("URL không được để trống"))
	}

	// 1. Prefixed TikTok internal ID (e.g. tt_7345678901234567890)
	if digits, ok := ExtractTikTokNumericID(trimmed); ok {
		return mo.Ok(ParsedMediaSource{
			SourceType:   domain.SourceTypeTikTok,
			VideoID:      FormatTikTokVideoID(digits),
			RawID:        digits,
			CanonicalURL: fmt.Sprintf("https://www.tiktok.com/video/%s", digits),
		})
	}

	// 2. Try YouTube first (includes 11-char bare YouTube IDs)
	if ytRes := ExtractYouTubeVideoID(trimmed); ytRes.IsOk() {
		ytID := ytRes.MustGet()
		return mo.Ok(ParsedMediaSource{
			SourceType:   domain.SourceTypeYouTube,
			VideoID:      ytID,
			RawID:        ytID,
			CanonicalURL: fmt.Sprintf("https://www.youtube.com/watch?v=%s", ytID),
		})
	}

	// 3. Try TikTok URL
	normalized := trimmed
	if !strings.HasPrefix(strings.ToLower(normalized), "http://") && !strings.HasPrefix(strings.ToLower(normalized), "https://") {
		normalized = "https://" + normalized
	}
	parsed, err := url.Parse(normalized)
	if err == nil && (strings.EqualFold(parsed.Scheme, "http") || strings.EqualFold(parsed.Scheme, "https")) && IsAllowedTikTokHost(parsed.Hostname()) {
		host := strings.ToLower(parsed.Hostname())
		path := parsed.Path

		if tiktokPhotoPathRegex.MatchString(path) {
			return mo.Err[ParsedMediaSource](errors.New("link ảnh trượt (TikTok Photo) chưa được hỗ trợ, vui lòng nhập link video TikTok"))
		}

		if m := tiktokFullVideoRegex.FindStringSubmatch(path); len(m) == 2 {
			digits := m[1]
			cleanURL := fmt.Sprintf("https://www.tiktok.com%s", strings.TrimRight(path, "/"))
			return mo.Ok(ParsedMediaSource{
				SourceType:   domain.SourceTypeTikTok,
				VideoID:      FormatTikTokVideoID(digits),
				RawID:        digits,
				CanonicalURL: cleanURL,
			})
		}

		if m := tiktokMobileVRegex.FindStringSubmatch(path); len(m) == 2 {
			digits := m[1]
			return mo.Ok(ParsedMediaSource{
				SourceType:   domain.SourceTypeTikTok,
				VideoID:      FormatTikTokVideoID(digits),
				RawID:        digits,
				CanonicalURL: fmt.Sprintf("https://www.tiktok.com/video/%s", digits),
			})
		}

		// Short links: vt.tiktok.com/<code>, vm.tiktok.com/<code>, tiktok.com/t/<code>
		if (host == "vt.tiktok.com" || host == "vm.tiktok.com" || strings.HasPrefix(strings.ToLower(path), "/t/")) && tiktokShortPathRegex.MatchString(path) {
			cleanShort := fmt.Sprintf("https://%s%s", host, path)
			return mo.Ok(ParsedMediaSource{
				SourceType:           domain.SourceTypeTikTok,
				CanonicalURL:         cleanShort,
				NeedsRedirectResolve: true,
			})
		}

		return mo.Err[ParsedMediaSource](errors.New("định dạng URL TikTok không hợp lệ (cần link video TikTok hoặc link chia sẻ vt.tiktok.com / vm.tiktok.com)"))
	}

	return mo.Err[ParsedMediaSource](errors.New("định dạng URL không hợp lệ (chỉ hỗ trợ liên kết YouTube hoặc TikTok)"))
}
