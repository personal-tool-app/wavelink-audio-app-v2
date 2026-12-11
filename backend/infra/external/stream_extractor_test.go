package external_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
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

func TestPrepareWritableCookiesFile(t *testing.T) {
	// 1. Empty path returns empty string and nil error
	path, cleanup, err := external.PrepareWritableCookiesFile("   ")
	if err != nil || path != "" {
		t.Fatalf("expected empty path/nil err for blank input, got path=%q err=%v", path, err)
	}
	cleanup()

	// 2. Missing file returns IsNotExist
	missing := filepath.Join(t.TempDir(), "missing.txt")
	_, cleanup, err = external.PrepareWritableCookiesFile(missing)
	if !os.IsNotExist(err) {
		t.Fatalf("expected os.IsNotExist for missing file, got %v", err)
	}
	cleanup()

	// 3. Whitespace-only file returns empty path so yt-dlp does not fail on empty jar
	emptyFile := filepath.Join(t.TempDir(), "empty.txt")
	if err := os.WriteFile(emptyFile, []byte("   \n"), 0o644); err != nil {
		t.Fatal(err)
	}
	path, cleanup, err = external.PrepareWritableCookiesFile(emptyFile)
	if err != nil || path != "" {
		t.Fatalf("expected empty path/nil err for whitespace file, got path=%q err=%v", path, err)
	}
	cleanup()

	// 4. Read-only cookies file produces a distinct writable temp copy that cleans up cleanly
	srcFile := filepath.Join(t.TempDir(), "cookies.txt")
	content := "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tabc123\n"
	if err := os.WriteFile(srcFile, []byte(content), 0o444); err != nil {
		t.Fatal(err)
	}
	tempPath, cleanup, err := external.PrepareWritableCookiesFile(srcFile)
	if err != nil {
		t.Fatalf("PrepareWritableCookiesFile failed: %v", err)
	}
	if tempPath == "" || tempPath == srcFile {
		t.Fatalf("expected distinct temp file path, got %q", tempPath)
	}
	gotBytes, err := os.ReadFile(tempPath)
	if err != nil || string(gotBytes) != content {
		t.Fatalf("unexpected temp cookie content: %q err=%v", string(gotBytes), err)
	}
	if err := os.WriteFile(tempPath, []byte(content+"# updated\n"), 0o600); err != nil {
		t.Fatalf("expected temp cookies file to be writable, got %v", err)
	}
	cleanup()
	if _, err := os.Stat(tempPath); !os.IsNotExist(err) {
		t.Fatalf("expected cleanup to remove temp file %q, stat err=%v", tempPath, err)
	}
}

func TestYtDlpExtractor_UsesWritableTempCookiesCopy(t *testing.T) {
	dir := t.TempDir()
	srcCookies := filepath.Join(dir, "cookies.txt")
	cookieBody := "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\txyz\n"
	if err := os.WriteFile(srcCookies, []byte(cookieBody), 0o444); err != nil {
		t.Fatal(err)
	}

	// Build a tiny cross-platform mock yt-dlp executable that writes back to --cookies (like save_cookies)
	recordedCookiePathFile := filepath.Join(dir, "used_cookie_path.txt")
	mockSrc := filepath.Join(dir, "main.go")
	mockProgram := `package main
import (
	"fmt"
	"os"
)
func main() {
	var cookiePath string
	for i := 1; i < len(os.Args)-1; i++ {
		if os.Args[i] == "--cookies" {
			cookiePath = os.Args[i+1]
		}
	}
	if cookiePath == "" {
		fmt.Fprintln(os.Stderr, "missing --cookies arg")
		os.Exit(2)
	}
	_ = os.WriteFile(` + "`" + recordedCookiePathFile + "`" + `, []byte(cookiePath), 0o600)
	if err := os.WriteFile(cookiePath, []byte("# updated cookie jar\n"), 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "save_cookies failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Print(` + "`" + `{"url":"https://rr1.googlevideo.com/videoplayback?itag=139&clen=12345","ext":"m4a","protocol":"https","filesize":12345,"duration":60.0,"format_id":"139","abr":48.0}` + "`" + `)
}
`
	if err := os.WriteFile(mockSrc, []byte(mockProgram), 0o600); err != nil {
		t.Fatal(err)
	}
	mockBin := filepath.Join(dir, "mock-yt-dlp")
	if runtime.GOOS == "windows" {
		mockBin += ".exe"
	}
	buildCmd := exec.Command("go", "build", "-o", mockBin, mockSrc)
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("failed to build mock yt-dlp: %v\n%s", err, string(out))
	}

	ex := external.NewYtDlpExtractor(mockBin, srcCookies, "", 1, time.Hour)
	info, err := ex.ExtractWithOptions(context.Background(), "qaTA9b1ckoE", external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	})
	if err != nil {
		t.Fatalf("expected ExtractWithOptions to succeed with read-only source cookies, got: %v", err)
	}
	if info == nil || info.Itag != 139 || !strings.Contains(info.URL, "googlevideo.com") {
		t.Fatalf("unexpected extracted info: %+v", info)
	}

	usedCookieBytes, err := os.ReadFile(recordedCookiePathFile)
	if err != nil {
		t.Fatalf("expected mock yt-dlp to record --cookies path: %v", err)
	}
	usedCookiePath := strings.TrimSpace(string(usedCookieBytes))
	if usedCookiePath == "" || usedCookiePath == srcCookies {
		t.Fatalf("expected yt-dlp to receive temp cookies copy, got %q", usedCookiePath)
	}
	if _, err := os.Stat(usedCookiePath); !os.IsNotExist(err) {
		t.Fatalf("expected temp cookies file %q to be deleted after extraction, stat err=%v", usedCookiePath, err)
	}
}

func TestYtDlpExtractor_PotProviderArgsAndValidation(t *testing.T) {
	dir := t.TempDir()
	argsLogFile := filepath.Join(dir, "args.txt")
	mockSrc := filepath.Join(dir, "main.go")
	mockProgram := `package main
import (
	"fmt"
	"os"
	"strings"
)
func main() {
	_ = os.WriteFile(` + "`" + argsLogFile + "`" + `, []byte(strings.Join(os.Args[1:], "\n")), 0o600)
	fmt.Print(` + "`" + `{"url":"https://rr1.googlevideo.com/videoplayback?itag=139&clen=12345","ext":"m4a","protocol":"https","filesize":12345,"duration":60.0,"format_id":"139","abr":48.0}` + "`" + `)
}
`
	if err := os.WriteFile(mockSrc, []byte(mockProgram), 0o600); err != nil {
		t.Fatal(err)
	}
	mockBin := filepath.Join(dir, "mock-yt-dlp-pot")
	if runtime.GOOS == "windows" {
		mockBin += ".exe"
	}
	if out, err := exec.Command("go", "build", "-o", mockBin, mockSrc).CombinedOutput(); err != nil {
		t.Fatalf("failed to build mock yt-dlp: %v\n%s", err, string(out))
	}

	// 1. Valid http URL with trailing slash trims slash and passes youtubepot-bgutilhttp:base_url
	ex := external.NewYtDlpExtractor(mockBin, "", "", 1, time.Hour)
	ex.PotProviderURL = " http://pot-provider:4416/ "
	if _, err := ex.ExtractWithOptions(context.Background(), "qaTA9b1ckoE", external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	}); err != nil {
		t.Fatalf("ExtractWithOptions failed: %v", err)
	}
	rawArgs, err := os.ReadFile(argsLogFile)
	if err != nil {
		t.Fatal(err)
	}
	argsStr := string(rawArgs)
	if !strings.Contains(argsStr, "--extractor-args\nyoutubepot-bgutilhttp:base_url=http://pot-provider:4416") {
		t.Fatalf("expected bgutil extractor-args in args, got:\n%s", argsStr)
	}

	// 2. TikTok stream does NOT receive YouTube PO token extractor args
	if _, err := ex.ExtractWithOptions(context.Background(), "tt_7345678901234567890", external.StreamExtractOptions{
		SourceType: "tiktok",
		SourceURL:  "https://www.tiktok.com/@a/video/7345678901234567890",
	}); err != nil {
		t.Fatalf("TikTok ExtractWithOptions failed: %v", err)
	}
	rawTikTokArgs, _ := os.ReadFile(argsLogFile)
	if strings.Contains(string(rawTikTokArgs), "youtubepot-bgutilhttp") {
		t.Fatalf("did not expect YouTube POT args for TikTok stream, got:\n%s", string(rawTikTokArgs))
	}

	// 3. Invalid scheme is ignored safely without injecting malformed args
	ex.PotProviderURL = "javascript:alert(1)"
	if _, err := ex.ExtractWithOptions(context.Background(), "qaTA9b1ckoE", external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	}); err != nil {
		t.Fatalf("ExtractWithOptions with invalid POT URL failed: %v", err)
	}
	rawInvalidArgs, _ := os.ReadFile(argsLogFile)
	if strings.Contains(string(rawInvalidArgs), "youtubepot-bgutilhttp") {
		t.Fatalf("did not expect invalid POT URL to inject args, got:\n%s", string(rawInvalidArgs))
	}
}

func TestProxyURLParsingMaskingAndYtDlpArgs(t *testing.T) {
	// 1. ParseProxyURL validation
	if parsed, err := external.ParseProxyURL("  "); err != nil || parsed != nil {
		t.Fatalf("expected nil/nil for blank proxy, got parsed=%v err=%v", parsed, err)
	}
	parsedSocks, err := external.ParseProxyURL("SOCKS5H://warp:9091")
	if err != nil || parsedSocks == nil || parsedSocks.String() != "socks5h://warp:9091" {
		t.Fatalf("expected normalized socks5h URL, got %v err=%v", parsedSocks, err)
	}
	if _, err := external.ParseProxyURL("ftp://proxy.local:21"); err == nil {
		t.Fatalf("expected error for unsupported proxy scheme")
	}
	if _, err := external.ParseProxyURL("socks5://"); err == nil {
		t.Fatalf("expected error for missing proxy host")
	}
	if _, err := external.ParseProxyURL("http://proxy:8080\n--evil"); err == nil {
		t.Fatalf("expected error for newline in proxy URL")
	}

	// 2. MaskProxyURL redacts password
	masked := external.MaskProxyURL("http://alice:superSecretPass@proxy.example.com:8080")
	if strings.Contains(masked, "superSecretPass") || !strings.Contains(masked, "alice:") || !strings.Contains(masked, "proxy.example.com:8080") {
		t.Fatalf("expected masked proxy URL to redact password, got %q", masked)
	}

	// 3. YtDlpExtractor passes --proxy for valid proxy URL and skips invalid proxy URL
	dir := t.TempDir()
	argsLogFile := filepath.Join(dir, "proxy_args.txt")
	mockSrc := filepath.Join(dir, "main.go")
	mockProgram := `package main
import (
	"fmt"
	"os"
	"strings"
)
func main() {
	_ = os.WriteFile(` + "`" + argsLogFile + "`" + `, []byte(strings.Join(os.Args[1:], "\n")), 0o600)
	fmt.Print(` + "`" + `{"url":"https://rr1.googlevideo.com/videoplayback?itag=139&clen=12345","ext":"m4a","protocol":"https","filesize":12345,"duration":60.0,"format_id":"139","abr":48.0}` + "`" + `)
}
`
	if err := os.WriteFile(mockSrc, []byte(mockProgram), 0o600); err != nil {
		t.Fatal(err)
	}
	mockBin := filepath.Join(dir, "mock-yt-dlp-proxy")
	if runtime.GOOS == "windows" {
		mockBin += ".exe"
	}
	if out, err := exec.Command("go", "build", "-o", mockBin, mockSrc).CombinedOutput(); err != nil {
		t.Fatalf("failed to build mock yt-dlp: %v\n%s", err, string(out))
	}

	ex := external.NewYtDlpExtractor(mockBin, "", "", 1, time.Hour)
	ex.ProxyURL = "SOCKS5H://warp:9091"
	if _, err := ex.ExtractWithOptions(context.Background(), "9ZIrbMw1G7A", external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	}); err != nil {
		t.Fatalf("ExtractWithOptions with proxy failed: %v", err)
	}
	rawArgs, err := os.ReadFile(argsLogFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawArgs), "--proxy\nsocks5h://warp:9091") {
		t.Fatalf("expected --proxy socks5h://warp:9091 in args, got:\n%s", string(rawArgs))
	}

	// TikTok also uses --proxy so upstream fetch IP stays consistent
	if _, err := ex.ExtractWithOptions(context.Background(), "tt_7345678901234567890", external.StreamExtractOptions{
		SourceType: "tiktok",
		SourceURL:  "https://www.tiktok.com/@a/video/7345678901234567890",
	}); err != nil {
		t.Fatalf("TikTok ExtractWithOptions with proxy failed: %v", err)
	}
	rawTikTokArgs, _ := os.ReadFile(argsLogFile)
	if !strings.Contains(string(rawTikTokArgs), "--proxy\nsocks5h://warp:9091") {
		t.Fatalf("expected TikTok extraction to also use --proxy, got:\n%s", string(rawTikTokArgs))
	}

	// Invalid proxy scheme is safely omitted
	ex.ProxyURL = "ftp://invalid:21"
	if _, err := ex.ExtractWithOptions(context.Background(), "9ZIrbMw1G7A", external.StreamExtractOptions{
		Quality: external.StreamQualitySaver,
	}); err != nil {
		t.Fatalf("ExtractWithOptions with invalid proxy failed: %v", err)
	}
	rawInvalidArgs, _ := os.ReadFile(argsLogFile)
	if strings.Contains(string(rawInvalidArgs), "--proxy") {
		t.Fatalf("did not expect invalid proxy to inject --proxy arg, got:\n%s", string(rawInvalidArgs))
	}
}
