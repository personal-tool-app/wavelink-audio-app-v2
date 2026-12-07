package external

import (
	"testing"

	"audio-app-backend/core/domain"
)

func TestNormalizeTikTokYtDlpMeta(t *testing.T) {
	meta, err := normalizeTikTokYtDlpMeta(tiktokYtDlpMeta{
		ID:          "7345678901234567890",
		Title:       "Truyện đêm khuya phần 1 #audiobook",
		Description: "Mô tả đầy đủ của video TikTok",
		Uploader:    "truyenaudio_vn",
		Thumbnail:   "https://p16-sign-sg.tiktokcdn.com/thumb.jpeg",
		Duration:    185.6,
		WebpageURL:  "https://www.tiktok.com/@truyenaudio_vn/video/7345678901234567890",
		Tags:        []string{"audiobook", "truyen"},
	}, "https://vt.tiktok.com/ZSF123/")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if meta.SourceType != domain.SourceTypeTikTok {
		t.Errorf("SourceType = %q, want %q", meta.SourceType, domain.SourceTypeTikTok)
	}
	if meta.VideoID != "tt_7345678901234567890" {
		t.Errorf("VideoID = %q, want tt_7345678901234567890", meta.VideoID)
	}
	if meta.CanonicalURL != "https://www.tiktok.com/@truyenaudio_vn/video/7345678901234567890" {
		t.Errorf("CanonicalURL = %q", meta.CanonicalURL)
	}
	if meta.DurationSeconds != 186 {
		t.Errorf("DurationSeconds = %d, want 186", meta.DurationSeconds)
	}
	if meta.Author != "truyenaudio_vn" {
		t.Errorf("Author = %q, want truyenaudio_vn", meta.Author)
	}
}

func TestNormalizeTikTokYtDlpMeta_SanitizesInvalidWebpageURL(t *testing.T) {
	meta, err := normalizeTikTokYtDlpMeta(tiktokYtDlpMeta{
		ID:         "7345678901234567890",
		Title:      "Test",
		WebpageURL: "https://evil.example/hack",
	}, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := "https://www.tiktok.com/video/7345678901234567890"
	if meta.CanonicalURL != want {
		t.Errorf("CanonicalURL = %q, want %q", meta.CanonicalURL, want)
	}
}
