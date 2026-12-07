-- Migration 007: Add source_type classification and widen youtube_video_id for multi-source (YouTube / TikTok)
ALTER TABLE youtube_videos
  ADD COLUMN source_type VARCHAR(20) NOT NULL DEFAULT 'youtube',
  MODIFY COLUMN youtube_video_id VARCHAR(64) NOT NULL;

CREATE INDEX idx_youtube_videos_source_type ON youtube_videos (source_type);
