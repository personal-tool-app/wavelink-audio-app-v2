import { API_BASE } from '@/lib/axiosClient';
import { getBuildEnvValue, getWindowRuntimeEnv } from '@/lib/runtimeEnv';
import type { MyMembership, StreamQuality, User } from '@/types';

export type AudioEngineMode = 'stream' | 'youtube';

export const STREAM_QUALITY_STORAGE_KEY = 'wavelink_stream_quality';

export interface StreamQualityOptionMeta {
  label: string;
  shortLabel: string;
  badgeLabel: string;
  playerBadgeText: string;
  bandwidthHint: string;
  description: string;
  toastMessage: string;
  requiresVip?: boolean;
}

export const STREAM_QUALITY_OPTIONS: Record<StreamQuality, StreamQualityOptionMeta> = {
  saver: {
    label: 'Tiết Kiệm 4G (Khuyên dùng)',
    shortLabel: 'Tiết Kiệm 4G',
    badgeLabel: 'TIẾT KIỆM 4G (~48-61 KBPS)',
    playerBadgeText: 'Direct Audio · Tiết kiệm 4G (~21 MB/h)',
    bandwidthHint: '~21–26 MB/h',
    description:
      'Ưu tiên luồng giọng nói bitrate thấp giúp tiết kiệm hơn 60% dung lượng 4G khi nghe truyện dài tập (~21–26 MB/giờ).',
    toastMessage: 'Đã bật chế độ Tiết kiệm 4G (~48–61 kbps, ~21–26 MB/giờ).',
  },
  standard: {
    label: 'Tiêu Chuẩn (Âm thanh rõ)',
    shortLabel: 'Tiêu Chuẩn',
    badgeLabel: 'TIÊU CHUẨN (~128 KBPS)',
    playerBadgeText: 'Direct Audio · Tiêu chuẩn (~56 MB/h)',
    bandwidthHint: '~56 MB/h',
    description:
      'Cân bằng tốt giữa độ trong của giọng đọc, nhạc nền và lưu lượng mạng (M4A/AAC ~128 kbps, ~56 MB/giờ).',
    toastMessage: 'Đã chuyển sang chất lượng Tiêu chuẩn (~128 kbps, ~56 MB/giờ).',
  },
  high: {
    label: 'Chất Lượng Cao Nhất (Opus HD)',
    shortLabel: 'Cao Nhất (VIP)',
    badgeLabel: 'CAO NHẤT VIP (~160-256 KBPS)',
    playerBadgeText: 'Direct Audio · Cao nhất (VIP ~55–115 MB/h)',
    bandwidthHint: '~55–115 MB/h',
    description:
      'Ưu tiên luồng bitrate gốc cao nhất (Opus 48 kHz không nén DRC, lên tới 256 kbps khi nguồn YouTube hỗ trợ). Chỉ dành cho hội viên VIP còn hạn.',
    toastMessage: 'Đã bật chất lượng Cao Nhất (Opus 48 kHz / tới 256 kbps theo nguồn YouTube).',
    requiresVip: true,
  },
};

export function normalizeStreamQuality(raw?: string | null): StreamQuality {
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'standard') return 'standard';
  if (clean === 'high') return 'high';
  return 'saver';
}

export function getStreamQuality(): StreamQuality {
  if (typeof localStorage !== 'undefined') {
    try {
      return normalizeStreamQuality(localStorage.getItem(STREAM_QUALITY_STORAGE_KEY));
    } catch {}
  }
  return 'saver';
}

export function setStreamQuality(quality: StreamQuality): StreamQuality {
  const normalized = normalizeStreamQuality(quality);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STREAM_QUALITY_STORAGE_KEY, normalized);
      const keysToClear: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('wavelink_stream_url_')) {
          keysToClear.push(k);
        }
      }
      keysToClear.forEach((k) => localStorage.removeItem(k));
    } catch {}
  }
  return normalized;
}

/**
 * Checks whether the current account holds an active paid VIP membership (or ADMIN role)
 * within its validity window. Matches backend logic.IsActiveVIPOrAdmin.
 */
export function hasHighQualityAccess(
  user?: Pick<User, 'role' | 'membership' | 'vipExpiresAt' | 'isGuest'> | null,
  myMembership?: Pick<MyMembership, 'isVip' | 'role' | 'vipExpiresAt'> | null
): boolean {
  if (user?.isGuest) {
    return false;
  }
  const nowMs = Date.now();
  if (user?.role === 'ADMIN' || myMembership?.role === 'ADMIN') {
    return true;
  }
  if (myMembership) {
    if (!myMembership.isVip) return false;
    if (myMembership.vipExpiresAt) {
      const exp = Date.parse(myMembership.vipExpiresAt);
      if (Number.isFinite(exp) && exp <= nowMs) return false;
    }
    return true;
  }
  if (!user) return false;
  const hasVipFlag = user.role === 'VIP' || user.membership === 'VIP';
  if (!hasVipFlag) return false;
  if (user.vipExpiresAt) {
    const exp = Date.parse(user.vipExpiresAt);
    if (Number.isFinite(exp) && exp <= nowMs) return false;
  }
  return true;
}

export function getEffectiveStreamQuality(canUseHigh: boolean): StreamQuality {
  const configured = getStreamQuality();
  if (configured === 'high' && !canUseHigh) {
    return 'standard';
  }
  return configured;
}

/**
 * Determines whether the frontend should use the Direct Audio Stream Proxy (`stream`)
 * or legacy YouTube IFrame (`youtube`).
 */
export function getAudioEngineMode(): AudioEngineMode {
  if (typeof window !== 'undefined') {
    const win = window as unknown as {
      __WAVELINK_MEDIA_BRIDGE__?: boolean;
      __WAVELINK_APP_STREAM_READY__?: boolean;
    };
    // Legacy APK webview ships an injected script that hijacks HTMLMediaElement.pause & Visibility API.
    // Until the user installs the updated APK (`__WAVELINK_APP_STREAM_READY__`), keep YouTube fallback safe.
    if (win.__WAVELINK_MEDIA_BRIDGE__ && !win.__WAVELINK_APP_STREAM_READY__) {
      return 'youtube';
    }

    try {
      const override = localStorage.getItem('wavelink_audio_engine_override');
      if (override === 'youtube' || override === 'stream') {
        return override;
      }
    } catch {}

    const runtime = getWindowRuntimeEnv();
    const runtimeMode = runtime?.AUDIO_ENGINE || runtime?.VITE_AUDIO_ENGINE;
    if (runtimeMode === 'youtube' || runtimeMode === 'stream') {
      return runtimeMode;
    }
  }

  const envMode = getBuildEnvValue(['NEXT_PUBLIC_AUDIO_ENGINE', 'VITE_AUDIO_ENGINE']);
  if (envMode === 'youtube' || envMode === 'stream') {
    return envMode;
  }

  return 'stream';
}

/**
 * Resolves the direct origin for `/stream/:videoId` requests.
 * Always targets the VPS / stream host directly rather than Next.js `/api/v1` rewrites.
 */
export function resolveStreamBaseUrl(): string {
  const runtime = getWindowRuntimeEnv();
  const runtimeUrl = runtime?.STREAM_BASE_URL || runtime?.VITE_STREAM_BASE_URL;
  if (runtimeUrl && runtimeUrl.trim().length > 0) {
    return runtimeUrl.trim().replace(/\/+$/, '');
  }

  const envUrl = getBuildEnvValue(['NEXT_PUBLIC_STREAM_BASE_URL', 'VITE_STREAM_BASE_URL']);
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }

  // Derive origin from API_BASE (e.g. https://api.domain.com/api/v1 -> https://api.domain.com)
  const stripped = API_BASE.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  if (stripped && /^https?:\/\//i.test(stripped)) {
    return stripped;
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }

  return 'http://localhost:8080';
}

/**
 * Builds the absolute playback URL for HTML5 <audio>.
 */
export function buildStreamUrl(streamUrlFromApi: string | undefined, videoId: string, token: string): string {
  if (streamUrlFromApi && /^https?:\/\//i.test(streamUrlFromApi)) {
    return streamUrlFromApi;
  }
  const base = resolveStreamBaseUrl();
  if (streamUrlFromApi && streamUrlFromApi.startsWith('/')) {
    return `${base}${streamUrlFromApi}`;
  }
  return `${base}/stream/${encodeURIComponent(videoId)}?st=${encodeURIComponent(token)}`;
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

const FAILED_VIDEOS_KEY = 'wavelink_stream_failed_videos';

export function markVideoStreamFailed(videoId: string): void {
  if (!videoId || typeof sessionStorage === 'undefined') return;
  try {
    const raw = sessionStorage.getItem(FAILED_VIDEOS_KEY);
    const set = new Set<string>(raw ? JSON.parse(raw) : []);
    set.add(videoId);
    sessionStorage.setItem(FAILED_VIDEOS_KEY, JSON.stringify(Array.from(set)));
  } catch {}
}

export function isVideoStreamFailed(videoId: string): boolean {
  if (!videoId || typeof sessionStorage === 'undefined') return false;
  try {
    const raw = sessionStorage.getItem(FAILED_VIDEOS_KEY);
    if (!raw) return false;
    const arr: string[] = JSON.parse(raw);
    return Array.isArray(arr) && arr.includes(videoId);
  } catch {
    return false;
  }
}

export function clearVideoStreamFailed(videoId: string): void {
  if (!videoId || typeof sessionStorage === 'undefined') return;
  try {
    const raw = sessionStorage.getItem(FAILED_VIDEOS_KEY);
    if (!raw) return;
    const arr: string[] = JSON.parse(raw);
    sessionStorage.setItem(FAILED_VIDEOS_KEY, JSON.stringify(arr.filter((id) => id !== videoId)));
  } catch {}
}
