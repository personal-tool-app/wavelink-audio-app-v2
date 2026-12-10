package external

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"time"

	"audio-app-backend/core/domain"
	"audio-app-backend/core/logic"
)

type tiktokYtDlpMeta struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Uploader    string   `json:"uploader"`
	Creator     string   `json:"creator"`
	Channel     string   `json:"channel"`
	Thumbnail   string   `json:"thumbnail"`
	Duration    float64  `json:"duration"`
	WebpageURL  string   `json:"webpage_url"`
	Tags        []string `json:"tags"`
}

type tiktokOEmbedResp struct {
	Title        string `json:"title"`
	AuthorName   string `json:"author_name"`
	ThumbnailURL string `json:"thumbnail_url"`
}

// ResolveTikTokShortURL follows redirects for vt.tiktok.com / vm.tiktok.com links
// and returns a validated canonical TikTok URL.
func ResolveTikTokShortURL(ctx context.Context, rawURL string) (string, error) {
	if !logic.IsAllowedTikTokURL(rawURL) {
		return "", errors.New("URL TikTok không hợp lệ")
	}
	client := &http.Client{
		Timeout: 10 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 6 {
				return errors.New("quá nhiều chuyển hướng")
			}
			if !logic.IsAllowedTikTokHost(req.URL.Hostname()) {
				return errors.New("chuyển hướng sang miền không thuộc TikTok")
			}
			return nil
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")

	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	_ = resp.Body.Close()
	if resp.Request == nil || resp.Request.URL == nil {
		return rawURL, nil
	}
	finalURL := resp.Request.URL.String()
	if !logic.IsAllowedTikTokURL(finalURL) {
		return "", errors.New("URL sau chuyển hướng không thuộc TikTok")
	}
	return finalURL, nil
}

// FetchTikTokMetadata retrieves real video metadata (ID, title, author, thumbnail, duration, canonical URL)
// from TikTok using yt-dlp as primary strategy and TikTok oEmbed as fallback.
func FetchTikTokMetadata(ctx context.Context, rawURL, ytDlpPath, cookiesFile string) (*YouTubeMetadata, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	parsedRes := logic.ParseMediaURL(rawURL)
	if parsedRes.IsError() {
		return nil, parsedRes.Error()
	}
	parsed := parsedRes.MustGet()
	if parsed.SourceType != domain.SourceTypeTikTok {
		return nil, errors.New("URL không phải liên kết TikTok")
	}

	targetURL := parsed.CanonicalURL
	if !logic.IsAllowedTikTokURL(targetURL) {
		return nil, errors.New("URL TikTok không hợp lệ")
	}

	// Strategy 1: yt-dlp JSON metadata (exact duration, canonical URL, numeric video ID, thumbnail)
	if meta, err := fetchTikTokMetadataViaYtDlp(ctx, targetURL, ytDlpPath, cookiesFile); err == nil && meta != nil {
		return meta, nil
	}

	// Strategy 2: Resolve short link + TikTok official oEmbed fallback
	resolvedURL := targetURL
	if parsed.NeedsRedirectResolve {
		if rURL, err := ResolveTikTokShortURL(ctx, targetURL); err == nil && rURL != "" {
			resolvedURL = rURL
			if reParsed := logic.ParseMediaURL(resolvedURL); reParsed.IsOk() && reParsed.MustGet().VideoID != "" {
				parsed = reParsed.MustGet()
				resolvedURL = parsed.CanonicalURL
			}
		}
	}

	if parsed.VideoID == "" {
		return nil, errors.New("không thể trích xuất ID video TikTok (video riêng tư, đã bị xóa hoặc yt-dlp chưa khả dụng)")
	}

	oembedMeta, err := fetchTikTokOEmbed(ctx, resolvedURL, parsed.VideoID)
	if err != nil {
		return nil, fmt.Errorf("video TikTok không tồn tại, ở chế độ riêng tư hoặc không thể lấy thông tin: %w", err)
	}
	return oembedMeta, nil
}

func fetchTikTokMetadataViaYtDlp(ctx context.Context, targetURL, ytDlpPath, cookiesFile string) (*YouTubeMetadata, error) {
	bin := strings.TrimSpace(ytDlpPath)
	if bin == "" {
		bin = "yt-dlp"
	}
	if _, err := exec.LookPath(bin); err != nil {
		return nil, fmt.Errorf("yt-dlp not available: %w", err)
	}

	cmdCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	args := []string{
		"--no-playlist",
		"--no-warnings",
		"--skip-download",
		"--no-check-certificates",
		"-j",
	}
	if trimmedCookies := strings.TrimSpace(cookiesFile); trimmedCookies != "" {
		tempCookies, cleanupCookies, cookieErr := PrepareWritableCookiesFile(trimmedCookies)
		if cookieErr == nil && tempCookies != "" {
			defer cleanupCookies()
			args = append(args, "--cookies", tempCookies)
		}
	}
	args = append(args, "--", targetURL)

	cmd := exec.CommandContext(cmdCtx, bin, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		errMsg := strings.TrimSpace(stderr.String())
		if errMsg == "" {
			errMsg = err.Error()
		}
		return nil, fmt.Errorf("yt-dlp tiktok metadata failed: %s", errMsg)
	}

	var parsed tiktokYtDlpMeta
	if err := json.Unmarshal(stdout.Bytes(), &parsed); err != nil {
		return nil, fmt.Errorf("invalid yt-dlp tiktok json: %w", err)
	}
	return normalizeTikTokYtDlpMeta(parsed, targetURL)
}

func normalizeTikTokYtDlpMeta(raw tiktokYtDlpMeta, fallbackURL string) (*YouTubeMetadata, error) {
	rawID := strings.TrimSpace(raw.ID)
	if rawID == "" {
		if re := logic.ParseMediaURL(raw.WebpageURL); re.IsOk() && re.MustGet().RawID != "" {
			rawID = re.MustGet().RawID
		} else if re := logic.ParseMediaURL(fallbackURL); re.IsOk() && re.MustGet().RawID != "" {
			rawID = re.MustGet().RawID
		}
	}
	if rawID == "" {
		return nil, errors.New("yt-dlp did not return TikTok video ID")
	}

	videoID := logic.FormatTikTokVideoID(rawID)
	title := strings.TrimSpace(raw.Title)
	if title == "" {
		title = strings.TrimSpace(raw.Description)
	}
	if title == "" {
		title = "Audio TikTok - " + rawID
	}
	// Trim overly long TikTok caption titles cleanly (rune-safe) to fit VARCHAR(255)
	if titleRunes := []rune(title); len(titleRunes) > 220 {
		title = strings.TrimSpace(string(titleRunes[:217])) + "..."
	}

	author := strings.TrimSpace(raw.Creator)
	if author == "" {
		author = strings.TrimSpace(raw.Uploader)
	}
	if author == "" {
		author = strings.TrimSpace(raw.Channel)
	}
	if author == "" {
		author = "TikTok Creator"
	}

	canonicalURL := strings.TrimSpace(raw.WebpageURL)
	if !logic.IsAllowedTikTokURL(canonicalURL) {
		canonicalURL = fmt.Sprintf("https://www.tiktok.com/video/%s", rawID)
	}

	dur := int(raw.Duration + 0.5)
	if dur < 0 {
		dur = 0
	}

	return &YouTubeMetadata{
		SourceType:        domain.SourceTypeTikTok,
		VideoID:           videoID,
		CanonicalURL:      canonicalURL,
		Title:             title,
		Author:            author,
		ThumbnailURL:      strings.TrimSpace(raw.Thumbnail),
		DurationSeconds:   dur,
		FormattedDuration: logic.FormatDuration(dur),
		Description:       strings.TrimSpace(raw.Description),
		Keywords:          raw.Tags,
	}, nil
}

func fetchTikTokOEmbed(ctx context.Context, targetURL, videoID string) (*YouTubeMetadata, error) {
	endpoint := "https://www.tiktok.com/oembed?url=" + url.QueryEscape(targetURL)
	client := &http.Client{Timeout: 8 * time.Second}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("tiktok oembed HTTP %d", resp.StatusCode)
	}

	var oe tiktokOEmbedResp
	if err := json.NewDecoder(resp.Body).Decode(&oe); err != nil {
		return nil, err
	}
	title := strings.TrimSpace(oe.Title)
	if title == "" {
		return nil, errors.New("tiktok oembed returned empty title")
	}
	if titleRunes := []rune(title); len(titleRunes) > 220 {
		title = strings.TrimSpace(string(titleRunes[:217])) + "..."
	}
	author := strings.TrimSpace(oe.AuthorName)
	if author == "" {
		author = "TikTok Creator"
	}

	dur := logic.InferDuration(title, 0)
	return &YouTubeMetadata{
		SourceType:        domain.SourceTypeTikTok,
		VideoID:           videoID,
		CanonicalURL:      targetURL,
		Title:             title,
		Author:            author,
		ThumbnailURL:      strings.TrimSpace(oe.ThumbnailURL),
		DurationSeconds:   dur,
		FormattedDuration: logic.FormatDuration(dur),
		Description:       title,
	}, nil
}

// FetchMediaMetadata routes metadata fetching to YouTube or TikTok based on the URL.
func FetchMediaMetadata(ctx context.Context, rawURL, ytDlpPath, cookiesFile string) (*YouTubeMetadata, error) {
	parsedRes := logic.ParseMediaURL(rawURL)
	if parsedRes.IsError() {
		return nil, parsedRes.Error()
	}
	parsed := parsedRes.MustGet()
	if parsed.SourceType == domain.SourceTypeTikTok {
		return FetchTikTokMetadata(ctx, rawURL, ytDlpPath, cookiesFile)
	}
	meta, err := FetchYouTubeMetadata(parsed.VideoID)
	if err != nil {
		return nil, err
	}
	meta.SourceType = domain.SourceTypeYouTube
	meta.CanonicalURL = parsed.CanonicalURL
	return meta, nil
}
