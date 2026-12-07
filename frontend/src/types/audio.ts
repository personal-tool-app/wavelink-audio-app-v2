export interface Episode {
  id: number;
  audioId?: number;
  episodeNumber: number;
  title: string;
  startSeconds: number;
  endSeconds: number;
  duration?: number;
  completed?: boolean;
  progressPercent?: number;
  positionSeconds?: number;
  isLocked?: boolean;
  isVip?: boolean;
}

export type AudioSourceType = 'youtube' | 'tiktok';

export interface AudioItem {
  id: number;
  sourceType?: AudioSourceType;
  youtubeVideoId: string;
  youtubeUrl: string;
  title: string;
  author: string;
  channel?: string;
  description?: string;
  categoryId: number;
  categoryName?: string;
  tags?: string[];
  thumbnailUrl: string;
  totalDurationSeconds: number;
  formattedDuration?: string;
  totalEpisodes: number;
  status?: string; // 'ACTIVE' | 'PLAYING' | 'HIDDEN'
  streamStatus?: 'UNKNOWN' | 'OK' | 'FAILED';
  audioMime?: string;
  currentEpisodeId?: number;
  currentEpisodeNumber?: number;
  currentEpisodeTitle?: string;
  lastPositionSeconds?: number;
  formattedPosition?: string;
  progressPercent?: number;
  isFavorite?: boolean;
  isVIPOnly?: boolean;
  isVipOnly?: boolean;
  freeEpisodesCount?: number;
  createdBy?: number;
  createdAt?: string;
  updatedAt?: string;
  episodes?: Episode[];
  viewCount?: number;
  seriesId?: number;
  seriesTitle?: string;
  seriesOrder?: number;
}

export interface AudioFilter {
  search?: string;
  categoryId?: number | null;
  status?: string | null; // 'all' | 'my' | 'listening' | 'completed' | 'favorite'
  tag?: string;
  page?: number;
  limit?: number;
  pageSize?: number;
  my?: boolean;
  userId?: number | string;
  createdBy?: number | string;
  sort?: string;
  fields?: 'lite' | 'catalog';
  all?: boolean;
  excludeSeries?: boolean;
  sourceType?: AudioSourceType | 'all' | '';
}

export interface SuggestedTag {
  id?: number;
  name: string;
  slug: string;
  isNew: boolean;
  score?: number;
}

export interface StoryClassification {
  categoryId: number;
  categoryName: string;
  categorySlug: string;
  categoryConfidence: number;
  reasons?: string[];
  tags: SuggestedTag[];
}

export interface YouTubePreviewData {
  sourceType?: AudioSourceType;
  videoId: string;
  canonicalUrl?: string;
  title: string;
  author: string;
  durationSeconds: number;
  formattedDuration: string;
  thumbnailUrl: string;
  description?: string;
  keywords?: string[];
  classification?: StoryClassification;
}

export interface ImportYouTubePayload {
  url: string;
  categoryId: number;
  tags: string[];
  autoClassify?: boolean;
  blockSizeSeconds?: number;
  durationSeconds?: number;
  isVipOnly?: boolean;
  freeEpisodesCount?: number;
  seriesId?: number;
  seriesTitle?: string;
}

export interface ImportResult {
  duplicate?: boolean;
  audio: AudioItem;
}

export interface ImportQuota {
  isGuest: boolean;
  isVipOrAdmin: boolean;
  todayImportCount: number;
  maxImportsPerDay: number;
  remaining: number;
  canImport: boolean;
  reason?: string;
}

export type StreamQuality = 'saver' | 'standard' | 'high';

export interface StreamTokenResponse {
  streamToken: string;
  videoId: string;
  streamPath: string;
  streamUrl: string;
  expiresAt: string;
  streamStatus?: 'UNKNOWN' | 'OK' | 'FAILED';
  audioMime?: string;
  quality?: StreamQuality;
}

export interface SeriesItem {
  id: number;
  seriesId: number;
  audioId: number;
  sortOrder: number;
  customTitle?: string;
  createdAt?: string;
  updatedAt?: string;
  audio?: AudioItem;
}

export interface Series {
  id: number;
  title: string;
  slug?: string;
  description?: string;
  author?: string;
  thumbnailUrl?: string;
  categoryId: number;
  categoryName?: string;
  status?: string;
  isVipOnly?: boolean;
  createdBy?: number;
  createdAt?: string;
  updatedAt?: string;
  items?: SeriesItem[];
  totalParts: number;
  totalEpisodes: number;
  totalDurationSeconds: number;
  formattedDuration?: string;
  viewCount?: number;
  progressPercent?: number;
  currentAudioId?: number;
  currentEpisodeId?: number;
  currentPartNumber?: number;
  lastPositionSeconds?: number;
}

export interface CreateSeriesPayload {
  title: string;
  description?: string;
  author?: string;
  thumbnailUrl?: string;
  categoryId?: number;
  isVipOnly?: boolean;
  audioIds?: number[];
  items?: Array<{ audioId: number; sortOrder?: number; customTitle?: string }>;
}

export interface UpdateSeriesPayload {
  title?: string;
  description?: string;
  author?: string;
  thumbnailUrl?: string;
  categoryId?: number;
  status?: string;
  isVipOnly?: boolean;
}

export interface AuthorHighlightSummary {
  name: string;
  audioCount: number;
  totalEpisodes: number;
  totalViews: number;
  sampleThumbnail: string;
}

export interface HomeSummaryData {
  topPopular: AudioItem[];
  marathonPicks: AudioItem[];
  seriesCandidates: AudioItem[];
  seriesList?: Series[];
  topAuthors: AuthorHighlightSummary[];
}
