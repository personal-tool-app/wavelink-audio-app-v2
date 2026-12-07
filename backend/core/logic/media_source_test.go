package logic_test

import (
	"testing"

	"audio-app-backend/core/domain"
	"audio-app-backend/core/logic"
)

func TestParseMediaURL(t *testing.T) {
	tests := []struct {
		name           string
		input          string
		wantErr        bool
		wantSourceType string
		wantVideoID    string
		wantResolve    bool
	}{
		{
			name:           "YouTube standard watch URL",
			input:          "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
			wantSourceType: domain.SourceTypeYouTube,
			wantVideoID:    "dQw4w9WgXcQ",
		},
		{
			name:           "YouTube short URL",
			input:          "https://youtu.be/ymcBpznvRHM?si=abc",
			wantSourceType: domain.SourceTypeYouTube,
			wantVideoID:    "ymcBpznvRHM",
		},
		{
			name:           "TikTok standard user video URL",
			input:          "https://www.tiktok.com/@truyenaudio/video/7345678901234567890?is_from_webapp=1",
			wantSourceType: domain.SourceTypeTikTok,
			wantVideoID:    "tt_7345678901234567890",
		},
		{
			name:           "TikTok mobile /v/ URL",
			input:          "https://m.tiktok.com/v/7345678901234567890.html",
			wantSourceType: domain.SourceTypeTikTok,
			wantVideoID:    "tt_7345678901234567890",
		},
		{
			name:           "TikTok vt short URL",
			input:          "https://vt.tiktok.com/ZSabc1234/",
			wantSourceType: domain.SourceTypeTikTok,
			wantVideoID:    "",
			wantResolve:    true,
		},
		{
			name:           "TikTok vm short URL",
			input:          "https://vm.tiktok.com/ZMxyz9876/",
			wantSourceType: domain.SourceTypeTikTok,
			wantVideoID:    "",
			wantResolve:    true,
		},
		{
			name:           "TikTok /t/ short URL",
			input:          "https://www.tiktok.com/t/ZT8abc123/",
			wantSourceType: domain.SourceTypeTikTok,
			wantVideoID:    "",
			wantResolve:    true,
		},
		{
			name:           "TikTok prefixed storage ID",
			input:          "tt_7345678901234567890",
			wantSourceType: domain.SourceTypeTikTok,
			wantVideoID:    "tt_7345678901234567890",
		},
		{
			name:    "TikTok photo slideshow rejected",
			input:   "https://www.tiktok.com/@user/photo/7345678901234567890",
			wantErr: true,
		},
		{
			name:    "SSRF / spoofed domain rejected",
			input:   "https://evil.com/tiktok.com/@user/video/7345678901234567890",
			wantErr: true,
		},
		{
			name:    "CLI flag injection rejected",
			input:   "--exec=whoami",
			wantErr: true,
		},
		{
			name:    "Empty input rejected",
			input:   "   ",
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			res := logic.ParseMediaURL(tc.input)
			if tc.wantErr {
				if res.IsOk() {
					t.Fatalf("expected error for %q, got ok: %+v", tc.input, res.MustGet())
				}
				return
			}
			if res.IsError() {
				t.Fatalf("unexpected error for %q: %v", tc.input, res.Error())
			}
			got := res.MustGet()
			if got.SourceType != tc.wantSourceType {
				t.Errorf("sourceType = %q, want %q", got.SourceType, tc.wantSourceType)
			}
			if got.VideoID != tc.wantVideoID {
				t.Errorf("videoID = %q, want %q", got.VideoID, tc.wantVideoID)
			}
			if got.NeedsRedirectResolve != tc.wantResolve {
				t.Errorf("needsRedirectResolve = %v, want %v", got.NeedsRedirectResolve, tc.wantResolve)
			}
		})
	}
}

func TestIsAllowedTikTokURL(t *testing.T) {
	if !logic.IsAllowedTikTokURL("https://www.tiktok.com/@a/video/123456789012345") {
		t.Error("expected valid tiktok URL to pass")
	}
	if !logic.IsAllowedTikTokURL("https://vt.tiktok.com/ZSF123/") {
		t.Error("expected valid vt.tiktok.com URL to pass")
	}
	for _, bad := range []string{
		"",
		"-f best",
		"file:///etc/passwd",
		"https://not-tiktok.com/@a/video/123456789012345",
		"https://tiktok.com.evil.com/@a/video/123456789012345",
	} {
		if logic.IsAllowedTikTokURL(bad) {
			t.Errorf("expected %q to be rejected", bad)
		}
	}
}
