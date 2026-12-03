'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Flame,
  Eye,
  ListMusic,
  Play,
  Pause,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Plus,
  Tag,
  X,
  XCircle,
  LayoutGrid,
  Sparkles,
  Inbox,
  History,
  Layers,
  Clock,
  Hash,
  Mic2,
} from 'lucide-react';
import { useStats } from '@/hooks/useStats';
import { useAudios } from '@/hooks/useAudio';
import { useHomeSummary } from '@/hooks/useHomeSummary';
import { useRecentHistory } from '@/hooks/useHistory';
import { useCategories } from '@/hooks/useCategories';
import { buildPlayerPath } from '@/lib/slug';
import { useTags } from '@/hooks/useTags';
import { usePlayerStore, htmlAudioEngine } from '@/stores/playerStore';
import { useShallow } from 'zustand/react/shallow';
import { useAuthStore } from '@/stores/authStore';
import { HomeSkeleton } from '@/components/common/Skeletons';
import { ApkDownloadCard } from '@/components/common/ApkDownloadCard';
import { toast } from '@/components/ui/Toast';
import { PlaybackSpinner } from '@/components/ui/PlaybackSpinner';
import { formatTime, getOptimizedThumbnailUrl, handleImageFallback } from '@/lib/utils';
import { resolveAudioPlaybackContext, formatEpisodeListTitle } from '@/lib/playbackContext';
import { readLocalProgressSnapshot } from '@/lib/progressSnapshot';
import { getAudioListMeta } from '@/services/audioService';
import { api } from '@/services/api';
import { groupAudiosIntoSeries, groupTopAuthors } from '@/lib/seriesGrouping';
import { AudioItem, Category, Series, SystemStats } from '@/types';

const HERO_SWIPE_THRESHOLD_PX = 40;
const HERO_DRAG_ACTIVATE_PX = 10;

const GREETING_DISMISSED_SESSION_KEY = 'wavelink_hide_greeting_banner';
const SERIES_BATCH_SIZE = 10;
const HOME_AUDIO_BATCH_STEP = 35;
const HOME_AUDIO_MAX_ITEMS = 70;
const HOME_RECENT_HISTORY_DEFAULT = 6;

export interface HomePageProps {
  initialAudios?: AudioItem[];
  initialCatalogAudios?: AudioItem[];
  initialCategories?: Category[];
  initialStats?: SystemStats | null;
}

type ResolvePlaybackInput = Parameters<typeof resolveAudioPlaybackContext>[0];

interface HeroSlideCardProps {
  rawAudio: AudioItem;
  idx: number;
  fullAudio: ResolvePlaybackInput['fullAudio'];
  historyItem: ResolvePlaybackInput['historyItem'];
  playingAudio: NonNullable<ResolvePlaybackInput['livePlayer']>['currentAudio'];
  playingEpisode: NonNullable<ResolvePlaybackInput['livePlayer']>['currentEpisode'];
  playerDuration: number;
  isPlaying: boolean;
  isBuffering: boolean;
  playbackError: string | null | undefined;
  playbackStatus: NonNullable<ResolvePlaybackInput['livePlayer']>['playbackStatus'];
  isVipOrAdmin: boolean;
  play: (audio: AudioItem, ep?: AudioItem['episodes'] extends (infer E)[] | undefined ? E : never, seekSeconds?: number) => void;
  togglePlay: () => void;
  retryPlayback: () => void;
  onRequireVip: () => void;
}

const HeroSlideCard: React.FC<HeroSlideCardProps> = React.memo(
  ({
    rawAudio,
    idx,
    fullAudio,
    historyItem,
    playingAudio,
    playingEpisode,
    playerDuration,
    isPlaying,
    isBuffering,
    playbackError,
    playbackStatus,
    isVipOrAdmin,
    play,
    togglePlay,
    retryPlayback,
    onRequireVip,
  }) => {
    // Chỉ subscribe currentTime khi slide này là audio đang phát để tránh re-render toàn HomePage mỗi giây
    const liveSlideCurrentTime = usePlayerStore((s) =>
      s.currentAudio && String(s.currentAudio.id) === String(rawAudio.id)
        ? Math.floor(s.currentTime)
        : 0
    );

    const localSnapshot = readLocalProgressSnapshot(rawAudio.id);

    const ctx = resolveAudioPlaybackContext({
      audio: rawAudio,
      fullAudio,
      historyItem,
      localSnapshot,
      livePlayer: {
        currentAudio: playingAudio,
        currentEpisode: playingEpisode,
        currentTime: liveSlideCurrentTime,
        duration: playerDuration,
        isPlaying,
        isBuffering,
        playbackError,
        playbackStatus,
      },
    });

    const audio = ctx.audio;
    const activeEp = ctx.episode;
    const episodeDuration = ctx.durationSeconds;
    const currentPosition = ctx.positionSeconds;
    const progressPercent = ctx.progressPercent;
    const isThisLoaded = ctx.isCurrentTrack;
    const isThisPlaying = isThisLoaded && ctx.isPlaying;
    const isThisBuffering = isThisLoaded && ctx.isBuffering;
    const isThisError = isThisLoaded && ctx.hasError;

    const formattedPos = formatTime(currentPosition);
    const formattedEpDuration = formatTime(episodeDuration);

    const handlePlay = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (isThisLoaded) {
        if (isThisError) {
          retryPlayback();
          return;
        }
        togglePlay();
      } else {
        const isVipAudio = Boolean(audio.isVIPOnly || audio.isVipOnly);
        const totalEps = audio.totalEpisodes || audio.episodes?.length || 1;
        if (isVipAudio && !isVipOrAdmin && (totalEps <= 1 || (activeEp && activeEp.episodeNumber > 1))) {
          onRequireVip();
          return;
        }
        htmlAudioEngine.primeUserGesture();
        play(audio, activeEp, currentPosition > 0 ? currentPosition : undefined);
      }
    };

    return (
      <div
        data-testid={`hero-slide-${idx}`}
        className="w-full shrink-0 p-3.5 sm:p-4 flex flex-col gap-3 min-w-0"
      >
        <Link
          to={buildPlayerPath(audio)}
          draggable={false}
          className="relative block w-full aspect-[16/9] sm:aspect-[21/9] rounded-xl border-2 border-[var(--border-ink)] overflow-hidden bg-[#111113] shadow-comic-sm cursor-pointer group"
          aria-label={`Nghe ${audio.title}`}
        >
          <img
            src={getOptimizedThumbnailUrl(audio.thumbnailUrl, 'hero')}
            alt={audio.title}
            width={1280}
            height={720}
            draggable={false}
            loading={idx === 0 ? 'eager' : 'lazy'}
            decoding={idx === 0 ? 'sync' : 'async'}
            onError={(e) => handleImageFallback(e, audio.thumbnailUrl)}
            {...(idx === 0 ? ({ fetchpriority: 'high' } as Record<string, string>) : {})}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />

          <span
            className={`absolute top-2 left-2 badge-comic ${
              idx === 0 ? 'badge-comic-yellow' : idx === 1 ? 'badge-comic-blue' : 'badge-comic-red'
            } text-[10px] py-0.5 px-2 font-black`}
          >
            TOP #{idx + 1}
          </span>

          <div className="absolute top-2 right-2 flex items-center gap-1.5">
            <span className="badge-comic badge-comic-purple text-[9px] py-0.5 px-2 font-bold flex items-center gap-1">
              <Eye className="w-2.5 h-2.5" strokeWidth={2.5} />
              {(audio.viewCount || 0).toLocaleString()} lượt nghe
            </span>
            {(audio.isVIPOnly || audio.isVipOnly) && (
              <span className="badge-comic badge-comic-red text-[9px] py-0.5 px-2 font-bold">VIP</span>
            )}
          </div>

          <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2">
            <span className="badge-comic badge-comic-blue text-[9px] py-0.5 px-2 font-bold">
              {audio.categoryName || 'Chung'}
            </span>
            <span
              data-testid={`hero-episode-badge-${audio.id}`}
              className="badge-comic badge-comic-white text-[9px] py-0.5 px-2 font-black"
            >
              TẬP {String(activeEp?.episodeNumber || 1).padStart(2, '0')}
            </span>
          </div>
        </Link>

        <div className="flex flex-col gap-1.5 min-w-0">
          <Link to={buildPlayerPath(audio)} draggable={false} className="group">
            <h3 className="font-extrabold text-sm sm:text-base text-[var(--ink-primary)] line-clamp-2 group-hover:text-[#3A86FF] transition-colors leading-snug">
              {audio.title}
            </h3>
          </Link>

          <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
            <span className="font-semibold truncate">
              Tác giả: {audio.author || 'Đang cập nhật'}
            </span>
            <div className="flex items-center gap-2 font-mono font-bold shrink-0">
              <span>{progressPercent > 0 || currentPosition > 0 ? formattedPos : 'Khởi đầu'}</span>
              {(progressPercent > 0 || currentPosition > 0) && (
                <span className="badge-comic badge-comic-yellow text-[9px] py-0 px-1.5 font-mono">
                  TẬP {String(activeEp.episodeNumber || 1).padStart(2, '0')}: {progressPercent}%
                </span>
              )}
              <span className="text-[var(--ink-primary)] font-extrabold">
                {progressPercent > 0 || currentPosition > 0
                  ? formattedEpDuration
                  : audio.formattedDuration || '04:00:00'}
              </span>
            </div>
          </div>
        </div>

        {(progressPercent > 0 || currentPosition > 0) && (
          <div className="w-full bg-[var(--surface-muted)] h-2.5 rounded-full border-2 border-[var(--border-ink)] overflow-hidden relative">
            <div
              className="h-full bg-[#FFE600] transition-all duration-300"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2 border-t-2 border-[var(--border-ink)]/30">
          <Link
            to={buildPlayerPath(audio)}
            draggable={false}
            aria-label={`Danh sách tập - ${audio.title}`}
            className="btn-comic text-xs h-9 px-3 whitespace-nowrap"
          >
            <ListMusic className="w-3.5 h-3.5 shrink-0" strokeWidth={2.25} />
            <span>Danh sách tập</span>
          </Link>
          <button
            type="button"
            onClick={handlePlay}
            aria-busy={Boolean(isThisBuffering)}
            className={`btn-comic ${
              isThisError
                ? 'btn-comic-red'
                : isThisPlaying
                  ? 'btn-comic-yellow'
                  : 'btn-comic-primary'
            } text-xs h-9 px-4 font-black whitespace-nowrap`}
          >
            {isThisBuffering ? (
              <PlaybackSpinner
                size={16}
                thickness={2.5}
                color="#111113"
                trackColor="rgba(17, 17, 19, 0.2)"
              />
            ) : isThisError ? (
              <RefreshCw className="w-4 h-4 shrink-0" strokeWidth={2.5} />
            ) : isThisPlaying ? (
              <Pause className="w-4 h-4 fill-current shrink-0" strokeWidth={2.5} />
            ) : (
              <Play className="w-4 h-4 fill-current shrink-0" strokeWidth={2.5} />
            )}
            <span>
              {isThisBuffering
                ? 'Đang tải...'
                : isThisError
                  ? 'Thử lại'
                  : isThisPlaying
                    ? 'Tạm Dừng'
                    : progressPercent > 0 || currentPosition > 0
                      ? 'Cày Tiếp'
                      : 'Nghe Ngay'}
            </span>
          </button>
        </div>
      </div>
    );
  }
);
HeroSlideCard.displayName = 'HeroSlideCard';

type HomeFeedEntry =
  | { kind: 'series'; series: Series }
  | { kind: 'audio'; audio: AudioItem };

const HeroSeriesSlideCard: React.FC<{
  series: Series;
  idx: number;
  currentSeries: Series | null;
  isPlaying: boolean;
  isBuffering: boolean;
  playSeries: (series: Series) => void;
  togglePlay: () => void;
}> = React.memo(({ series, idx, currentSeries, isPlaying, isBuffering, playSeries, togglePlay }) => {
  const [loadingSeriesPlay, setLoadingSeriesPlay] = useState(false);
  const isThisLoaded = Boolean(currentSeries && currentSeries.id === series.id);
  const isThisPlaying = isThisLoaded && isPlaying;
  const isThisBuffering = (isThisLoaded && isBuffering) || loadingSeriesPlay;

  const handlePlay = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isThisLoaded) {
      togglePlay();
      return;
    }
    htmlAudioEngine.primeUserGesture();
    setLoadingSeriesPlay(true);
    try {
      const detail = await api.series.getSeriesById(series.id);
      if (detail && detail.items && detail.items.length > 0) {
        playSeries(detail);
      } else {
        toast.info('Bộ truyện chưa có tập phát khả dụng');
      }
    } catch {
      toast.error('Không thể tải bộ truyện để phát');
    } finally {
      setLoadingSeriesPlay(false);
    }
  };

  return (
    <div
      data-testid={`hero-slide-${idx}`}
      className="w-full shrink-0 p-3.5 sm:p-4 flex flex-col gap-3 min-w-0"
    >
      <Link
        to={`/series/${series.id}`}
        draggable={false}
        className="relative block w-full aspect-[16/9] sm:aspect-[21/9] rounded-xl border-2 border-[var(--border-ink)] overflow-hidden bg-[#111113] shadow-comic-sm cursor-pointer group"
        aria-label={`Nghe bộ ${series.title}`}
      >
        <img
          src={getOptimizedThumbnailUrl(series.thumbnailUrl || '/wavelink-icon.png', 'hero')}
          alt={series.title}
          width={1280}
          height={720}
          draggable={false}
          loading={idx === 0 ? 'eager' : 'lazy'}
          decoding={idx === 0 ? 'sync' : 'async'}
          onError={(e) => handleImageFallback(e, series.thumbnailUrl || '/wavelink-icon.png')}
          {...(idx === 0 ? ({ fetchpriority: 'high' } as Record<string, string>) : {})}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />

        <span
          className={`absolute top-2 left-2 badge-comic ${
            idx === 0 ? 'badge-comic-yellow' : idx === 1 ? 'badge-comic-blue' : 'badge-comic-red'
          } text-[10px] py-0.5 px-2 font-black`}
        >
          TOP #{idx + 1} · BỘ TRUYỆN
        </span>

        <div className="absolute top-2 right-2 flex items-center gap-1.5">
          <span className="badge-comic badge-comic-purple text-[9px] py-0.5 px-2 font-bold flex items-center gap-1">
            <Eye className="w-2.5 h-2.5" strokeWidth={2.5} />
            {(series.viewCount || 0).toLocaleString()} lượt nghe
          </span>
          {series.isVipOnly && (
            <span className="badge-comic badge-comic-red text-[9px] py-0.5 px-2 font-bold">VIP</span>
          )}
        </div>

        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2">
          <span className="badge-comic badge-comic-blue text-[9px] py-0.5 px-2 font-bold">
            {series.categoryName || 'Chung'}
          </span>
          <span className="badge-comic badge-comic-white text-[9px] py-0.5 px-2 font-black">
            {series.totalParts} PHẦN · {series.totalEpisodes} TẬP
          </span>
        </div>
      </Link>

      <div className="flex flex-col gap-1.5 min-w-0">
        <Link to={`/series/${series.id}`} draggable={false} className="group">
          <h3 className="font-extrabold text-sm sm:text-base text-[var(--ink-primary)] line-clamp-2 group-hover:text-[#3A86FF] transition-colors leading-snug">
            {series.title}
          </h3>
        </Link>

        <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
          <span className="font-semibold truncate">
            Tác giả: {series.author || 'Đang cập nhật'}
          </span>
          <span className="font-mono font-extrabold text-[var(--ink-primary)] shrink-0">
            {series.formattedDuration || formatTime(series.totalDurationSeconds || 0)}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 pt-2 border-t-2 border-[var(--border-ink)]/30">
        <Link
          to={`/series/${series.id}`}
          draggable={false}
          aria-label={`Danh sách tập - ${series.title}`}
          className="btn-comic text-xs h-9 px-3 whitespace-nowrap"
        >
          <ListMusic className="w-3.5 h-3.5 shrink-0" strokeWidth={2.25} />
          <span>Danh sách tập</span>
        </Link>
        <button
          type="button"
          onClick={handlePlay}
          aria-busy={Boolean(isThisBuffering)}
          className={`btn-comic ${
            isThisPlaying ? 'btn-comic-yellow' : 'btn-comic-primary'
          } text-xs h-9 px-4 font-black whitespace-nowrap`}
        >
          {isThisBuffering ? (
            <PlaybackSpinner
              size={16}
              thickness={2.5}
              color="#111113"
              trackColor="rgba(17, 17, 19, 0.2)"
            />
          ) : isThisPlaying ? (
            <Pause className="w-4 h-4 fill-current shrink-0" strokeWidth={2.5} />
          ) : (
            <Play className="w-4 h-4 fill-current shrink-0" strokeWidth={2.5} />
          )}
          <span>{isThisBuffering ? 'Đang tải...' : isThisPlaying ? 'Tạm Dừng' : 'Nghe Ngay'}</span>
        </button>
      </div>
    </div>
  );
});
HeroSeriesSlideCard.displayName = 'HeroSeriesSlideCard';

export const HomePage: React.FC<HomePageProps> = ({
  initialAudios,
  initialCatalogAudios,
  initialCategories,
  initialStats,
}) => {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const {
    currentAudio: playingAudio,
    currentEpisode: playingEpisode,
    currentSeries: playingSeries,
    duration: playerDuration,
    isPlaying,
    isBuffering,
    playbackError,
    playbackStatus,
    play,
    playSeries,
    togglePlay,
    retryPlayback,
  } = usePlayerStore(
    useShallow((s) => ({
      currentAudio: s.currentAudio,
      currentEpisode: s.currentEpisode,
      currentSeries: s.currentSeries,
      duration: s.duration,
      isPlaying: s.isPlaying,
      isBuffering: s.isBuffering,
      playbackError: s.playbackError,
      playbackStatus: s.playbackStatus,
      play: s.play,
      playSeries: s.playSeries,
      togglePlay: s.togglePlay,
      retryPlayback: s.retryPlayback,
    }))
  );

  const [homeTab, setHomeTab] = useState<'latest' | 'popular'>('latest');
  const [selectedCategory, setSelectedCategory] = useState<number | null>(null);
  const [audioBatchLimit, setAudioBatchLimit] = useState<number>(HOME_AUDIO_BATCH_STEP);

  useEffect(() => {
    setAudioBatchLimit(HOME_AUDIO_BATCH_STEP);
  }, [homeTab, selectedCategory]);
  const isDefaultHomeQuery = selectedCategory === null && homeTab === 'latest';
  const homeAudiosFilter = useMemo(
    () => ({
      page: 1,
      limit: audioBatchLimit,
      excludeSeries: true,
      ...(selectedCategory !== null ? { categoryId: selectedCategory } : {}),
      ...(homeTab === 'popular' ? { sort: 'popular' } : {}),
    }),
    [audioBatchLimit, selectedCategory, homeTab]
  );
  const { data: stats, isLoading: statsLoading } = useStats({ initialData: initialStats });
  const {
    data: audios = [],
    isLoading: audiosLoading,
    isFetching: audiosFetching,
  } = useAudios(
    homeAudiosFilter,
    {
      initialData:
        isDefaultHomeQuery && audioBatchLimit === HOME_AUDIO_BATCH_STEP ? initialAudios : undefined,
    }
  );
  const { data: homeSummary } = useHomeSummary({
    initialCatalogAudios,
  });
  const { data: history = [] } = useRecentHistory();
  const { data: categories = [] } = useCategories(false, { initialData: initialCategories });
  const { data: tags = [] } = useTags();
  const [heroIndex, setHeroIndex] = useState(0);
  const [isHovered, setIsHovered] = useState(false);
  const [isDraggingHero, setIsDraggingHero] = useState(false);
  const [heroDragOffsetPx, setHeroDragOffsetPx] = useState(0);
  const heroSwipeRef = useRef<{
    active: boolean;
    source: 'pointer' | 'touch' | null;
    startX: number;
    startY: number;
    pointerId: number | null;
    lockedAxis: 'x' | 'y' | null;
  }>({
    active: false,
    source: null,
    startX: 0,
    startY: 0,
    pointerId: null,
    lockedAxis: null,
  });
  const suppressHeroClickRef = useRef(false);
  const [isGreetingHidden, setIsGreetingHidden] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.sessionStorage.getItem(GREETING_DISMISSED_SESSION_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [visibleSeriesCount, setVisibleSeriesCount] = useState<number>(SERIES_BATCH_SIZE);
  const lastSeriesLoadAtRef = useRef(0);
  const [showAllHistory, setShowAllHistory] = useState(false);

  const handleDismissGreeting = () => {
    setIsGreetingHidden(true);
    try {
      window.sessionStorage.setItem(GREETING_DISMISSED_SESSION_KEY, 'true');
    } catch {
      // ignore storage errors
    }
  };

  const userName = user?.username || (user?.isGuest ? 'Khách Nghe Thử' : 'Độc Giả');
  const userRole = user?.role || 'GUEST';

  const audiosById = useMemo(() => {
    const map = new Map<string, AudioItem>();
    audios.forEach((a) => map.set(String(a.id), a));
    return map;
  }, [audios]);

  const historyByAudioId = useMemo(() => {
    const map = new Map<string, (typeof history)[number]>();
    history.forEach((item) => {
      const key = String(item.audioId);
      if (!map.has(key)) {
        map.set(key, item);
      }
    });
    return map;
  }, [history]);

  // Top 3 phổ biến nhất: gộp cả Bộ truyện (Series) + Audio lẻ chưa gom bộ, luôn sắp xếp theo lượt xem cao nhất
  const dbSeriesList = useMemo(() => homeSummary?.seriesList || [], [homeSummary?.seriesList]);

  const top3Entries = useMemo<HomeFeedEntry[]>(() => {
    const mergedById = new Map<string, AudioItem>();
    for (const item of homeSummary?.topPopular || []) {
      mergedById.set(String(item.id), item);
    }
    for (const item of audios) {
      const key = String(item.id);
      const existing = mergedById.get(key);
      if (!existing) {
        mergedById.set(key, item);
      } else {
        const mergedViews = Math.max(existing.viewCount || 0, item.viewCount || 0);
        mergedById.set(key, {
          ...existing,
          ...item,
          viewCount: mergedViews,
        });
      }
    }

    const candidates: Array<HomeFeedEntry & { views: number; dur: number; numId: number }> = [];
    for (const series of dbSeriesList) {
      candidates.push({
        kind: 'series',
        series,
        views: series.viewCount || 0,
        dur: series.totalDurationSeconds || 0,
        numId: Number(series.id) || 0,
      });
    }
    for (const audio of mergedById.values()) {
      candidates.push({
        kind: 'audio',
        audio,
        views: audio.viewCount || 0,
        dur: audio.totalDurationSeconds || 0,
        numId: Number(audio.id) || 0,
      });
    }
    if (candidates.length === 0) return [];
    return candidates
      .sort((a, b) => b.views - a.views || b.dur - a.dur || b.numId - a.numId)
      .slice(0, 3)
      .map((c) => (c.kind === 'series' ? { kind: 'series', series: c.series } : { kind: 'audio', audio: c.audio }));
  }, [homeSummary?.topPopular, audios, dbSeriesList]);

  useEffect(() => {
    if (heroIndex >= top3Entries.length && top3Entries.length > 0) {
      setHeroIndex(0);
    }
  }, [top3Entries.length, heroIndex]);

  useEffect(() => {
    if (top3Entries.length <= 1 || isHovered || isDraggingHero) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setHeroIndex((prev) => (prev + 1) % top3Entries.length);
    }, 5000);
    return () => clearInterval(interval);
  }, [top3Entries.length, isHovered, isDraggingHero]);

  const resetHeroSwipe = () => {
    heroSwipeRef.current = {
      active: false,
      source: null,
      startX: 0,
      startY: 0,
      pointerId: null,
      lockedAxis: null,
    };
    setIsDraggingHero(false);
    setHeroDragOffsetPx(0);
  };

  const finishHeroSwipe = (deltaX: number) => {
    const didSwipe = heroSwipeRef.current.lockedAxis === 'x' && Math.abs(deltaX) >= HERO_SWIPE_THRESHOLD_PX;
    if (didSwipe && top3Entries.length > 1) {
      suppressHeroClickRef.current = true;
      if (deltaX < 0) {
        setHeroIndex((prev) => (prev + 1) % top3Entries.length);
      } else {
        setHeroIndex((prev) => (prev - 1 + top3Entries.length) % top3Entries.length);
      }
      setTimeout(() => {
        suppressHeroClickRef.current = false;
      }, 250);
    }
    resetHeroSwipe();
  };

  const handleHeroPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (top3Entries.length <= 1) return;
    if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 1;
    heroSwipeRef.current = {
      active: true,
      source: 'pointer',
      startX: e.clientX,
      startY: e.clientY,
      pointerId: pid,
      lockedAxis: null,
    };
    suppressHeroClickRef.current = false;
  };

  const handleHeroPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = heroSwipeRef.current;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 1;
    if (!state.active || state.source !== 'pointer' || state.pointerId !== pid) return;
    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;
    if (!state.lockedAxis) {
      if (Math.abs(dx) < HERO_DRAG_ACTIVATE_PX && Math.abs(dy) < HERO_DRAG_ACTIVATE_PX) return;
      state.lockedAxis = Math.abs(dx) > Math.abs(dy) * 1.1 ? 'x' : 'y';
      if (state.lockedAxis === 'y') {
        resetHeroSwipe();
        return;
      }
      setIsDraggingHero(true);
      suppressHeroClickRef.current = true;
    }
    if (state.lockedAxis === 'x') {
      setHeroDragOffsetPx(Math.max(-160, Math.min(160, dx)));
    }
  };

  const handleHeroPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = heroSwipeRef.current;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 1;
    if (!state.active || state.source !== 'pointer' || state.pointerId !== pid) return;
    finishHeroSwipe(e.clientX - state.startX);
  };

  const handleHeroTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (top3Entries.length <= 1 || e.touches.length !== 1) return;
    if (heroSwipeRef.current.active && heroSwipeRef.current.source === 'pointer') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;
    const touch = e.touches[0];
    heroSwipeRef.current = {
      active: true,
      source: 'touch',
      startX: touch.clientX,
      startY: touch.clientY,
      pointerId: null,
      lockedAxis: null,
    };
    suppressHeroClickRef.current = false;
  };

  const handleHeroTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const state = heroSwipeRef.current;
    if (!state.active || state.source !== 'touch' || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;
    if (!state.lockedAxis) {
      if (Math.abs(dx) < HERO_DRAG_ACTIVATE_PX && Math.abs(dy) < HERO_DRAG_ACTIVATE_PX) return;
      state.lockedAxis = Math.abs(dx) > Math.abs(dy) * 1.1 ? 'x' : 'y';
      if (state.lockedAxis === 'y') {
        resetHeroSwipe();
        return;
      }
      setIsDraggingHero(true);
      suppressHeroClickRef.current = true;
    }
    if (state.lockedAxis === 'x') {
      setHeroDragOffsetPx(Math.max(-160, Math.min(160, dx)));
    }
  };

  const handleHeroTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const state = heroSwipeRef.current;
    if (!state.active || state.source !== 'touch') return;
    const touch = e.changedTouches[0];
    finishHeroSwipe((touch?.clientX ?? state.startX) - state.startX);
  };

  // Hợp nhất Series và Audio lẻ vào lưới chính (lọc thể loại + sắp xếp Mới nhất / Phổ biến)
  const displayEntries = useMemo<HomeFeedEntry[]>(() => {
    const entries: Array<HomeFeedEntry & { views: number; ts: number; numId: number }> = [];

    for (const s of dbSeriesList) {
      if (selectedCategory !== null && s.categoryId !== selectedCategory) continue;
      const parsedTs = Date.parse(s.updatedAt || s.createdAt || '');
      entries.push({
        kind: 'series',
        series: s,
        views: s.viewCount || 0,
        ts: Number.isFinite(parsedTs) ? parsedTs : Number(s.id) || 0,
        numId: Number(s.id) || 0,
      });
    }

    for (const a of audios) {
      if (selectedCategory !== null && a.categoryId !== selectedCategory) continue;
      const parsedTs = Date.parse(a.updatedAt || a.createdAt || '');
      entries.push({
        kind: 'audio',
        audio: a,
        views: a.viewCount || 0,
        ts: Number.isFinite(parsedTs) ? parsedTs : Number(a.id) || 0,
        numId: Number(a.id) || 0,
      });
    }

    if (homeTab === 'popular') {
      entries.sort((a, b) => b.views - a.views || b.numId - a.numId);
    } else {
      entries.sort((a, b) => b.ts - a.ts || b.numId - a.numId);
    }

    return entries.map((e) =>
      e.kind === 'series' ? { kind: 'series', series: e.series } : { kind: 'audio', audio: e.audio }
    );
  }, [dbSeriesList, audios, selectedCategory, homeTab]);

  const audiosMeta = getAudioListMeta(audios, homeAudiosFilter, user?.id);
  const totalAvailableAudios =
    audiosMeta?.total ??
    (selectedCategory === null
      ? Math.max(stats?.totalAudios ?? 0, audios.length)
      : audios.length);
  const reachedHomeAudioCap = audioBatchLimit >= HOME_AUDIO_MAX_ITEMS;
  const hasMoreAudios =
    !reachedHomeAudioCap &&
    !audiosLoading &&
    audios.length >= audioBatchLimit &&
    (totalAvailableAudios > audios.length || totalAvailableAudios === 0);

  const loadMoreAudios = () => {
    if (audiosFetching || !hasMoreAudios) return;
    setAudioBatchLimit((prev) => Math.min(HOME_AUDIO_MAX_ITEMS, prev + HOME_AUDIO_BATCH_STEP));
  };

  const handleAudiosHorizontalScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!hasMoreAudios || audiosFetching) return;
    const el = e.currentTarget;
    if (el.scrollLeft <= 0) return;
    if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 200) {
      loadMoreAudios();
    }
  };

  // Tự động gộp tất cả các bộ truyện nhiều phần có tên (>10 ký tự có nghĩa) & tác giả trùng nhau
  const seriesSourceAudios = homeSummary?.seriesCandidates?.length
    ? homeSummary.seriesCandidates
    : audios;
  const groupedSeries = useMemo(() => groupAudiosIntoSeries(seriesSourceAudios), [seriesSourceAudios]);

  useEffect(() => {
    setVisibleSeriesCount((prev) => {
      if (groupedSeries.length === 0) return SERIES_BATCH_SIZE;
      return Math.min(Math.max(prev, SERIES_BATCH_SIZE), groupedSeries.length);
    });
  }, [groupedSeries.length]);

  const visibleSeries = useMemo(
    () => groupedSeries.slice(0, visibleSeriesCount),
    [groupedSeries, visibleSeriesCount]
  );

  const handleSeriesScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (visibleSeriesCount >= groupedSeries.length) return;
    const el = e.currentTarget;
    if (el.scrollLeft <= 0) return;
    if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 160) {
      const now = Date.now();
      if (now - lastSeriesLoadAtRef.current < 250) return;
      lastSeriesLoadAtRef.current = now;
      setVisibleSeriesCount((prev) =>
        prev < groupedSeries.length
          ? Math.min(groupedSeries.length, prev + SERIES_BATCH_SIZE)
          : prev
      );
    }
  };

  // Cày Xuyên Đêm: gộp cả Bộ truyện (Series) dài và Audio lẻ có tổng thời lượng dài nhất, sắp xếp giảm dần theo thời gian
  const marathonEntries = useMemo<HomeFeedEntry[]>(() => {
    const mergedById = new Map<string, AudioItem>();
    for (const item of homeSummary?.marathonPicks || []) {
      mergedById.set(String(item.id), item);
    }
    for (const item of audios) {
      if (!mergedById.has(String(item.id))) {
        mergedById.set(String(item.id), item);
      }
    }

    const candidates: Array<HomeFeedEntry & { dur: number; views: number }> = [];
    for (const s of dbSeriesList) {
      if ((s.totalDurationSeconds || 0) > 0) {
        candidates.push({
          kind: 'series',
          series: s,
          dur: s.totalDurationSeconds || 0,
          views: s.viewCount || 0,
        });
      }
    }
    for (const a of mergedById.values()) {
      if ((a.totalDurationSeconds || 0) > 0) {
        candidates.push({
          kind: 'audio',
          audio: a,
          dur: a.totalDurationSeconds || 0,
          views: a.viewCount || 0,
        });
      }
    }

    return candidates
      .sort((a, b) => b.dur - a.dur || b.views - a.views)
      .slice(0, 20)
      .map((c) => (c.kind === 'series' ? { kind: 'series', series: c.series } : { kind: 'audio', audio: c.audio }));
  }, [homeSummary?.marathonPicks, audios, dbSeriesList]);

  // Tổng hợp Tag phổ biến từ hook tags + tags thực tế gắn trong danh sách truyện
  const discoveryTags = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const pushTag = (raw: string) => {
      const cleaned = raw.replace(/^#/, '').trim();
      if (!cleaned) return;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(cleaned);
    };

    tags.forEach((t) => pushTag(t.name));
    audios.forEach((a) => (a.tags || []).forEach(pushTag));
    return list.slice(0, 20);
  }, [tags, audios]);

  const topAuthors = useMemo(
    () => (homeSummary?.topAuthors?.length ? homeSummary.topAuthors : groupTopAuthors(audios, 15)),
    [homeSummary?.topAuthors, audios]
  );

  const isWaitingForInitialData =
    audios.length === 0 && dbSeriesList.length === 0 && (audiosLoading || statsLoading);

  if (isWaitingForInitialData) {
    return <HomeSkeleton />;
  }

  const selectedCategoryName = categories.find((c) => c.id === selectedCategory)?.name;

  return (
    <div className="w-full max-w-6xl mx-auto px-4 md:px-6 flex flex-col gap-6 pb-36 md:pb-28 pt-2 fade-in-comic overflow-x-clip">
      <h1 className="visually-hidden">
        WaveLink — Nghe Audio, Sách Nói &amp; Podcast YouTube Tắt Màn Hình
      </h1>

      {/* 1. Section Lời Chào (Có nút X để tắt trong phiên mở web) */}
      {!isGreetingHidden && (
        <div className="manga-bubble flex items-center justify-between gap-3 relative">
          <div className="flex flex-col min-w-0">
            <span className="text-[11px] font-black uppercase text-[var(--ink-secondary)] tracking-wider">
              Xin chào, <strong className="text-[var(--ink-primary)]">{userName}</strong>!
            </span>
            <span className="text-sm sm:text-base font-extrabold text-[var(--ink-primary)] leading-snug mt-0.5">
              Hôm nay bạn muốn cày bộ truyện hay podcast nào?
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {(stats || dbSeriesList.length > 0) && (
              <span className="hidden sm:inline-flex badge-comic badge-comic-white text-[10px] py-1 px-2">
                {stats?.totalAudios || audios.length + dbSeriesList.length} Audio
              </span>
            )}
            <span
              className={`badge-comic ${
                userRole === 'ADMIN'
                  ? 'badge-comic-red'
                  : userRole === 'VIP'
                    ? 'badge-comic-purple'
                    : 'badge-comic-yellow'
              } text-[10px]`}
            >
              {userRole}
            </span>
            <button
              type="button"
              onClick={handleDismissGreeting}
              aria-label="Đóng lời chào"
              title="Đóng lời chào trong phiên này"
              className="w-7 h-7 rounded-lg border-2 border-[var(--border-ink)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:bg-[#E63946] hover:text-white flex items-center justify-center shadow-comic-sm transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" strokeWidth={2.75} />
            </button>
          </div>
        </div>
      )}

      {/* 2. TOP 3 PHỔ BIẾN NHẤT (Hợp nhất Bộ truyện & Audio lẻ theo lượt xem cao nhất) */}
      <div className="w-full">
        {top3Entries.length > 0 ? (
          <section
            role="region"
            aria-roledescription="carousel"
            aria-label="Top audio phổ biến nhất"
            tabIndex={0}
            onKeyDown={(e) => {
              if (top3Entries.length <= 1) return;
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                setHeroIndex((prev) => (prev - 1 + top3Entries.length) % top3Entries.length);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                setHeroIndex((prev) => (prev + 1) % top3Entries.length);
              }
            }}
            className="flex flex-col gap-2.5 focus-visible:outline-2 focus-visible:outline-[#3A86FF] focus-visible:outline-offset-2 rounded-2xl"
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Flame className="w-4 h-4 text-[#E63946] shrink-0" strokeWidth={2.5} />
                <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)] tracking-tight truncate">
                  Top {top3Entries.length} Phổ Biến Nhất
                </h2>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {top3Entries.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setHeroIndex((prev) => (prev - 1 + top3Entries.length) % top3Entries.length)
                    }
                    className="w-9 h-9 rounded-lg bg-[var(--surface-card)] border-2 border-[var(--border-ink)] shadow-comic-sm flex items-center justify-center text-[var(--ink-primary)] hover:bg-[#FFE600] hover:text-[#111113] active:scale-95 transition-transform cursor-pointer"
                    aria-label="Truyện trước"
                  >
                    <ChevronLeft className="w-4 h-4" strokeWidth={2.5} />
                  </button>
                )}
                {top3Entries.map((entry, idx) => (
                  <button
                    key={entry.kind === 'series' ? `s-${entry.series.id}` : `a-${entry.audio.id}`}
                    type="button"
                    onClick={() => setHeroIndex(idx)}
                    className="min-w-[28px] min-h-[28px] flex items-center justify-center cursor-pointer"
                    aria-label={`Chuyển tới truyện số ${idx + 1}`}
                    aria-current={heroIndex === idx ? 'true' : undefined}
                  >
                    <span
                      className={`block h-2.5 rounded-full border-2 border-[#111113] transition-all duration-200 ${
                        heroIndex === idx
                          ? 'w-7 bg-[#FFE600] ring-2 ring-[#111113]/20'
                          : 'w-2.5 bg-[var(--surface-muted)] opacity-75 hover:opacity-100'
                      }`}
                    />
                  </button>
                ))}
                {top3Entries.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setHeroIndex((prev) => (prev + 1) % top3Entries.length)}
                    className="w-9 h-9 rounded-lg bg-[var(--surface-card)] border-2 border-[var(--border-ink)] shadow-comic-sm flex items-center justify-center text-[var(--ink-primary)] hover:bg-[#FFE600] hover:text-[#111113] active:scale-95 transition-transform cursor-pointer"
                    aria-label="Truyện kế tiếp"
                  >
                    <ChevronRight className="w-4 h-4" strokeWidth={2.5} />
                  </button>
                )}
              </div>
            </div>

            <span className="visually-hidden" aria-live="polite">
              {top3Entries[heroIndex]
                ? `Slide ${heroIndex + 1} trên ${top3Entries.length}: ${
                    top3Entries[heroIndex].kind === 'series'
                      ? top3Entries[heroIndex].series.title
                      : top3Entries[heroIndex].audio.title
                  }`
                : ''}
            </span>

            <div
              data-testid="hero-carousel-viewport"
              onPointerDown={handleHeroPointerDown}
              onPointerMove={handleHeroPointerMove}
              onPointerUp={handleHeroPointerUp}
              onPointerCancel={resetHeroSwipe}
              onPointerLeave={() => {
                if (heroSwipeRef.current.active && heroSwipeRef.current.source === 'pointer') {
                  finishHeroSwipe(heroDragOffsetPx);
                }
              }}
              onTouchStart={handleHeroTouchStart}
              onTouchMove={handleHeroTouchMove}
              onTouchEnd={handleHeroTouchEnd}
              onTouchCancel={resetHeroSwipe}
              onClickCapture={(e) => {
                if (suppressHeroClickRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  suppressHeroClickRef.current = false;
                }
              }}
              style={{ touchAction: 'pan-y', overscrollBehaviorX: 'contain' }}
              className="card-comic p-0 overflow-hidden relative select-none"
            >
              <div
                data-testid="hero-carousel-track"
                className={`flex ${
                  isDraggingHero ? 'transition-none' : 'transition-transform duration-500 ease-out'
                }`}
                style={{
                  transform:
                    heroDragOffsetPx !== 0
                      ? `translateX(calc(-${heroIndex * 100}% + ${heroDragOffsetPx}px))`
                      : `translateX(-${heroIndex * 100}%)`,
                }}
              >
                {top3Entries.map((entry, idx) =>
                  entry.kind === 'series' ? (
                    <HeroSeriesSlideCard
                      key={`hero-series-${entry.series.id}`}
                      series={entry.series}
                      idx={idx}
                      currentSeries={playingSeries}
                      isPlaying={isPlaying}
                      isBuffering={isBuffering}
                      playSeries={playSeries}
                      togglePlay={togglePlay}
                    />
                  ) : (
                    <HeroSlideCard
                      key={`hero-audio-${entry.audio.id}`}
                      rawAudio={entry.audio}
                      idx={idx}
                      fullAudio={audiosById.get(String(entry.audio.id)) || null}
                      historyItem={historyByAudioId.get(String(entry.audio.id)) || null}
                      playingAudio={playingAudio}
                      playingEpisode={playingEpisode}
                      playerDuration={playerDuration}
                      isPlaying={isPlaying}
                      isBuffering={isBuffering}
                      playbackError={playbackError}
                      playbackStatus={playbackStatus}
                      isVipOrAdmin={
                        user?.role === 'VIP' || user?.role === 'ADMIN' || user?.membership === 'VIP'
                      }
                      play={play}
                      togglePlay={togglePlay}
                      retryPlayback={retryPlayback}
                      onRequireVip={() => {
                        toast.error(
                          'Nội dung này độc quyền dành riêng cho thành viên VIP. Vui lòng nâng cấp gói!'
                        );
                        navigate('/membership');
                      }}
                    />
                  )
                )}
              </div>
            </div>
          </section>
        ) : (
          <section className="card-comic p-6 text-center flex flex-col items-center gap-3">
            <div className="w-14 h-14 rounded-2xl border-2 border-[#111113] bg-[#FFE600] text-[#111113] flex items-center justify-center shadow-comic-sm">
              <Headphones className="w-7 h-7" strokeWidth={2.25} />
            </div>
            <h3 className="font-extrabold text-base text-[var(--ink-primary)] uppercase">
              Chưa có truyện trong thư viện
            </h3>
            <p className="text-xs font-medium text-[var(--ink-secondary)] max-w-sm">
              Nhập liên kết YouTube để tạo audio cá nhân hóa đầu tiên và nghe chạy ngầm khi tắt màn hình.
            </p>
            <button
              type="button"
              onClick={() => navigate('/upload')}
              className="btn-comic btn-comic-yellow text-xs py-2 px-4"
            >
              <Plus className="w-4 h-4" strokeWidth={2.5} />
              <span>Nhập link YouTube</span>
            </button>
          </section>
        )}
      </div>

      {/* 3. KHÁM PHÁ THỂ LOẠI */}
      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Tag className="w-4 h-4 text-[#3A86FF]" strokeWidth={2.5} />
            <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)] tracking-tight">
              Khám Phá Thể Loại
            </h2>
          </div>
          {selectedCategory !== null && (
            <button
              type="button"
              onClick={() => setSelectedCategory(null)}
              className="text-xs font-bold text-[#E63946] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" /> Xóa lọc
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1.5 no-scrollbar flex-nowrap lg:flex-wrap">
          <button
            type="button"
            onClick={() => setSelectedCategory(null)}
            className={`btn-comic text-xs py-1.5 px-3 whitespace-nowrap shrink-0 ${
              selectedCategory === null ? 'btn-comic-yellow' : ''
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" strokeWidth={2.25} />
            <span>Tất cả</span>
          </button>

          {categories.map((c) => {
            const isSelected = selectedCategory === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCategory(isSelected ? null : c.id)}
                className={`btn-comic text-xs py-1.5 px-3 whitespace-nowrap shrink-0 ${
                  isSelected ? 'btn-comic-yellow' : ''
                }`}
              >
                <Tag className="w-3.5 h-3.5" strokeWidth={2.25} />
                <span>{c.name}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. SECTION MỚI NHẤT / PHỔ BIẾN */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-1.5 bg-[var(--surface-muted)] p-1 rounded-xl border-2 border-[var(--border-ink)] shadow-comic-sm">
            <button
              type="button"
              onClick={() => setHomeTab('latest')}
              className={`btn-comic text-xs py-1 px-3 font-black ${
                homeTab === 'latest'
                  ? 'btn-comic-yellow'
                  : 'bg-transparent border-transparent shadow-none text-[var(--ink-secondary)] hover:bg-[var(--surface-card)]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" strokeWidth={2.5} />
              <span>Mới Cập Nhật</span>
            </button>
            <button
              type="button"
              onClick={() => setHomeTab('popular')}
              className={`btn-comic text-xs py-1 px-3 font-black ${
                homeTab === 'popular'
                  ? 'btn-comic-yellow'
                  : 'bg-transparent border-transparent shadow-none text-[var(--ink-secondary)] hover:bg-[var(--surface-card)]'
              }`}
            >
              <Flame className="w-3.5 h-3.5 text-[#E63946]" strokeWidth={2.5} />
              <span>Phổ Biến</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {selectedCategoryName && (
              <span className="badge-comic badge-comic-blue text-[10px] py-0.5 px-2 font-bold">
                {selectedCategoryName}
              </span>
            )}
            <Link
              to="/library"
              aria-label="Xem tất cả audio trong thư viện"
              className="text-xs font-extrabold text-[#3A86FF] hover:underline flex items-center gap-0.5 cursor-pointer"
            >
              <span>Xem tất cả</span>
              <ChevronRight className="w-4 h-4" />
            </Link>
          </div>
        </div>

        {displayEntries.length === 0 ? (
          <div className="card-comic p-6 text-center flex flex-col items-center gap-2">
            <Inbox className="w-8 h-8 text-[var(--ink-muted)]" strokeWidth={2} />
            <span className="text-xs font-bold text-[var(--ink-secondary)]">
              Không có truyện nào phù hợp với bộ lọc hiện tại.
            </span>
            {selectedCategory !== null && (
              <button
                type="button"
                onClick={() => setSelectedCategory(null)}
                className="btn-comic btn-comic-yellow text-xs py-1.5 px-3 mt-1"
              >
                Xem tất cả thể loại
              </button>
            )}
          </div>
        ) : (
          <div
            data-testid="home-audios-scroller"
            onScroll={handleAudiosHorizontalScroll}
            className="flex overflow-x-auto sm:overflow-visible sm:grid sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 pb-2 no-scrollbar"
          >
            {displayEntries.slice(0, audioBatchLimit).map((entry, index) => {
              const isSeries = entry.kind === 'series';
              const key = isSeries ? `series-${entry.series.id}` : String(entry.audio.id);
              const to = isSeries ? `/series/${entry.series.id}` : buildPlayerPath(entry.audio);
              const thumb = isSeries
                ? entry.series.thumbnailUrl || '/wavelink-icon.png'
                : entry.audio.thumbnailUrl;
              const title = isSeries ? entry.series.title : entry.audio.title;
              const author = isSeries
                ? entry.series.author || 'YouTube'
                : entry.audio.author || 'Official';
              const categoryName = isSeries
                ? entry.series.categoryName || 'Chung'
                : entry.audio.categoryName || 'Chung';
              const views = isSeries ? entry.series.viewCount || 0 : entry.audio.viewCount || 0;
              const epCount = isSeries
                ? entry.series.totalEpisodes || entry.series.totalParts || 1
                : entry.audio.totalEpisodes || entry.audio.episodes?.length || 1;

              return (
                <Link
                  key={key}
                  to={to}
                  className="w-36 sm:w-auto flex flex-col gap-2 shrink-0 cursor-pointer group"
                >
                  <div className="relative">
                    {isSeries && (
                      <div
                        aria-hidden="true"
                        className="absolute top-1 left-1 right-0 bottom-0 rounded-2xl border-2 border-[var(--border-ink)] bg-[#FFE600] -z-0 translate-x-1 translate-y-1"
                      />
                    )}
                    <div className="card-comic w-full aspect-[3/4] overflow-hidden relative card-comic-interactive">
                      <img
                        src={getOptimizedThumbnailUrl(thumb, 'card')}
                        alt={title}
                        width={360}
                        height={480}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => handleImageFallback(e, thumb)}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />

                      <span className="absolute top-1.5 left-1.5 badge-comic badge-comic-purple text-[8px] py-0 px-1.5 font-black flex items-center gap-0.5">
                        {isSeries ? (
                          <>
                            <Layers className="w-2.5 h-2.5" strokeWidth={2.5} />
                            {entry.series.totalParts} PHẦN
                          </>
                        ) : (
                          <>
                            <Eye className="w-2.5 h-2.5" strokeWidth={2.5} />
                            {views.toLocaleString()}
                          </>
                        )}
                      </span>

                      {homeTab === 'popular' ? (
                        <span
                          className={`absolute top-1.5 right-1.5 badge-comic ${
                            index === 0
                              ? 'badge-comic-yellow'
                              : index === 1
                                ? 'badge-comic-blue'
                                : index === 2
                                  ? 'badge-comic-red'
                                  : 'badge-comic-white'
                          } text-[8px] py-0 px-1.5 font-black`}
                        >
                          #{index + 1}
                        </span>
                      ) : (
                        <span className="absolute top-1.5 right-1.5 badge-comic badge-comic-yellow text-[8px] py-0 px-1.5 font-black">
                          {epCount} TẬP
                        </span>
                      )}

                      <span className="absolute bottom-1.5 left-1.5 right-1.5 badge-comic badge-comic-blue text-[8px] py-0 px-1.5 truncate font-bold text-center justify-center">
                        {categoryName}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col">
                    <h3 className="font-extrabold text-xs sm:text-[13px] text-[var(--ink-primary)] line-clamp-2 leading-tight group-hover:text-[#3A86FF] transition-colors">
                      {title}
                    </h3>
                    <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ink-muted)] truncate mt-0.5">
                      <span className="truncate">{author}</span>
                      <span className="text-[10px] font-extrabold text-[var(--ink-secondary)] shrink-0 ml-1 flex items-center gap-0.5">
                        <Eye className="w-2.5 h-2.5 text-[#8338EC]" strokeWidth={2.5} />
                        {views}
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
        {hasMoreAudios ? (
          <div className="hidden sm:flex justify-center pt-1">
            <button
              type="button"
              data-testid="home-show-more-audios-btn"
              onClick={loadMoreAudios}
              disabled={audiosFetching}
              className="btn-comic text-xs py-2 px-5 cursor-pointer"
            >
              <span>{audiosFetching ? 'Đang tải...' : 'Xem thêm'}</span>
            </button>
          </div>
        ) : reachedHomeAudioCap && totalAvailableAudios > audios.length ? (
          <div className="flex justify-center pt-1">
            <Link
              to="/library"
              data-testid="home-library-cap-link"
              className="btn-comic btn-comic-yellow text-xs py-2 px-5 cursor-pointer"
            >
              <span>Xem thêm trong Thư viện</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        ) : null}
      </section>

      {/* 5. BỘ TRUYỆN NHIỀU PHẦN (Ưu tiên Series đã gom tường minh từ DB, kết hợp heuristic nếu có) */}
      {( (homeSummary?.seriesList && homeSummary.seriesList.length > 0) || groupedSeries.length > 0 ) && (
        <section className="flex flex-col gap-3 content-visibility-auto">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-[#8338EC]" strokeWidth={2.5} />
              <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)] tracking-tight">
                Bộ Truyện Nhiều Phần
              </h2>
            </div>
          </div>

          <div
            data-testid="series-horizontal-scroller"
            onScroll={handleSeriesScroll}
            className="flex overflow-x-auto gap-3.5 py-1 px-0.5 pb-2 no-scrollbar flex-nowrap"
          >
            {(homeSummary?.seriesList || []).map((series) => (
              <Link
                key={`db-series-${series.id}`}
                to={`/series/${series.id}`}
                className="w-40 sm:w-44 shrink-0 flex flex-col gap-2 cursor-pointer group"
              >
                <div className="relative pr-1.5 pb-1.5">
                  <div
                    aria-hidden="true"
                    className="absolute top-1.5 left-1.5 right-0 bottom-0 rounded-2xl border-2 border-[var(--border-ink)] bg-[#FFE600]"
                  />
                  <div className="card-comic w-full aspect-[3/4] overflow-hidden relative card-comic-interactive">
                    <img
                      src={getOptimizedThumbnailUrl(series.thumbnailUrl || '/wavelink-icon.png', 'card')}
                      alt={series.title}
                      width={360}
                      height={480}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => handleImageFallback(e, series.thumbnailUrl || '/wavelink-icon.png')}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />

                    <span className="absolute top-1.5 left-1.5 badge-comic badge-comic-purple text-[8px] py-0 px-1.5 font-black">
                      {series.totalParts} PHẦN
                    </span>

                    <span className="absolute top-1.5 right-1.5 badge-comic badge-comic-yellow text-[8px] py-0 px-1.5 font-black text-[#111113]">
                      {series.totalEpisodes} TẬP
                    </span>

                    <span className="absolute bottom-1.5 left-1.5 right-1.5 badge-comic badge-comic-blue text-[8px] py-0 px-1.5 truncate font-bold text-center justify-center">
                      {series.totalDurationSeconds > 0
                        ? formatTime(series.totalDurationSeconds)
                        : series.categoryName || 'Chung'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col">
                  <h3 className="font-extrabold text-xs sm:text-[13px] text-[var(--ink-primary)] line-clamp-2 leading-tight group-hover:text-[#3A86FF] transition-colors">
                    {series.title}
                  </h3>
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ink-muted)] truncate mt-0.5">
                    <span className="truncate">{series.author || 'YouTube'}</span>
                    <span className="text-[10px] font-extrabold text-[#3A86FF] shrink-0 ml-1 flex items-center">
                      <span>Nghe bộ</span>
                      <ChevronRight className="w-3 h-3" strokeWidth={2.5} />
                    </span>
                  </div>
                </div>
              </Link>
            ))}

            {visibleSeries.map((series) => (
              <Link
                key={series.key}
                to={`/library?search=${encodeURIComponent(series.searchQuery)}`}
                className="w-40 sm:w-44 shrink-0 flex flex-col gap-2 cursor-pointer group"
              >
                <div className="relative pr-1.5 pb-1.5">
                  <div
                    aria-hidden="true"
                    className="absolute top-1.5 left-1.5 right-0 bottom-0 rounded-2xl border-2 border-[var(--border-ink)] bg-[#FFE600]"
                  />
                  <div className="card-comic w-full aspect-[3/4] overflow-hidden relative card-comic-interactive">
                    <img
                      src={getOptimizedThumbnailUrl(series.thumbnailUrl, 'card')}
                      alt={series.seriesTitle}
                      width={360}
                      height={480}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => handleImageFallback(e, series.thumbnailUrl)}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />

                    <span className="absolute top-1.5 left-1.5 badge-comic badge-comic-purple text-[8px] py-0 px-1.5 font-black">
                      {series.partCount} PHẦN
                    </span>

                    <span className="absolute top-1.5 right-1.5 badge-comic badge-comic-yellow text-[8px] py-0 px-1.5 font-black text-[#111113]">
                      {series.totalEpisodes} TẬP
                    </span>

                    <span className="absolute bottom-1.5 left-1.5 right-1.5 badge-comic badge-comic-blue text-[8px] py-0 px-1.5 truncate font-bold text-center justify-center">
                      {series.totalDurationSeconds > 0
                        ? formatTime(series.totalDurationSeconds)
                        : series.categoryName || 'Chung'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col">
                  <h3 className="font-extrabold text-xs sm:text-[13px] text-[var(--ink-primary)] line-clamp-2 leading-tight group-hover:text-[#3A86FF] transition-colors">
                    {series.seriesTitle}
                  </h3>
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ink-muted)] truncate mt-0.5">
                    <span className="truncate">{series.author}</span>
                    <span className="text-[10px] font-extrabold text-[#3A86FF] shrink-0 ml-1 flex items-center">
                      <span>Trọn bộ</span>
                      <ChevronRight className="w-3 h-3" strokeWidth={2.5} />
                    </span>
                  </div>
                </div>
              </Link>
            ))}

            {visibleSeriesCount < groupedSeries.length && (
              <button
                type="button"
                onClick={() =>
                  setVisibleSeriesCount((prev) =>
                    Math.min(groupedSeries.length, prev + SERIES_BATCH_SIZE)
                  )
                }
                className="w-40 shrink-0 card-comic p-3 flex flex-col items-center justify-center gap-2 text-center hover:bg-[#FFE600] hover:text-[#111113] transition-colors cursor-pointer"
              >
                <Plus className="w-6 h-6" strokeWidth={2.5} />
                <span className="font-comic font-extrabold text-xs uppercase">
                  Xem thêm
                </span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* 6. TỪ KHÓA NỔI BẬT */}
      {discoveryTags.length > 0 && (
        <section className="card-comic p-4 flex flex-col gap-3 content-visibility-auto">
          <div className="flex items-center gap-1.5">
            <Hash className="w-4 h-4 text-[#E63946]" strokeWidth={2.5} />
            <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)] tracking-tight">
              Từ Khóa Nổi Bật
            </h2>
          </div>
          <div className="flex items-center gap-2 overflow-x-auto py-1 px-0.5 no-scrollbar flex-nowrap">
            {discoveryTags.map((tag) => (
              <Link
                key={tag}
                to={`/library?search=${encodeURIComponent(tag)}`}
                className="badge-comic badge-comic-white hover:bg-[#FFE600] hover:text-[#111113] transition-colors text-[11px] py-1 px-2.5 shrink-0 cursor-pointer font-bold"
              >
                #{tag}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* 7. CÀY XUYÊN ĐÊM (Hiện theo hàng ngang, gộp cả Series dài & Audio dài) */}
      {marathonEntries.length > 0 && (
        <section className="flex flex-col gap-3 content-visibility-auto">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-[#2A9D8F]" strokeWidth={2.5} />
              <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)] tracking-tight">
                Cày Xuyên Đêm
              </h2>
            </div>
            <Link
              to="/library"
              aria-label="Xem thêm audio dài trong thư viện"
              className="text-xs font-extrabold text-[#3A86FF] hover:underline flex items-center gap-0.5 cursor-pointer"
            >
              <span>Thư viện</span>
              <ChevronRight className="w-4 h-4" />
            </Link>
          </div>

          <div
            data-testid="marathon-horizontal-scroller"
            className="flex overflow-x-auto gap-3.5 py-1 px-0.5 pb-2 no-scrollbar flex-nowrap"
          >
            {marathonEntries.map((entry) => {
              const isSeries = entry.kind === 'series';
              const key = isSeries ? `marathon-series-${entry.series.id}` : `marathon-${entry.audio.id}`;
              const to = isSeries ? `/series/${entry.series.id}` : buildPlayerPath(entry.audio);
              const thumb = isSeries
                ? entry.series.thumbnailUrl || '/wavelink-icon.png'
                : entry.audio.thumbnailUrl;
              const title = isSeries ? entry.series.title : entry.audio.title;
              const author = isSeries
                ? entry.series.author || 'YouTube'
                : entry.audio.author || 'Official';
              const categoryName = isSeries
                ? entry.series.categoryName || 'Chung'
                : entry.audio.categoryName || 'Chung';
              const durText = isSeries
                ? entry.series.formattedDuration || formatTime(entry.series.totalDurationSeconds || 0)
                : entry.audio.formattedDuration || formatTime(entry.audio.totalDurationSeconds || 0);
              const epCount = isSeries
                ? entry.series.totalEpisodes || entry.series.totalParts || 1
                : entry.audio.totalEpisodes || entry.audio.episodes?.length || 1;
              const views = isSeries ? entry.series.viewCount || 0 : entry.audio.viewCount || 0;

              return (
                <Link
                  key={key}
                  to={to}
                  className="w-40 sm:w-44 shrink-0 flex flex-col gap-2 cursor-pointer group"
                >
                  <div className="card-comic w-full aspect-[3/4] overflow-hidden relative card-comic-interactive">
                    <img
                      src={getOptimizedThumbnailUrl(thumb, 'card')}
                      alt={title}
                      width={360}
                      height={480}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => handleImageFallback(e, thumb)}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />

                    <span className="absolute top-1.5 left-1.5 badge-comic badge-comic-yellow text-[8px] py-0 px-1.5 font-mono font-black text-[#111113] flex items-center gap-0.5">
                      <Clock className="w-2.5 h-2.5" strokeWidth={2.5} />
                      {durText}
                    </span>

                    <span className="absolute top-1.5 right-1.5 badge-comic badge-comic-purple text-[8px] py-0 px-1.5 font-black text-white">
                      {epCount} TẬP
                    </span>

                    <span className="absolute bottom-1.5 left-1.5 right-1.5 badge-comic badge-comic-blue text-[8px] py-0 px-1.5 truncate font-bold text-center justify-center">
                      {categoryName}
                    </span>
                  </div>

                  <div className="flex flex-col">
                    <h3 className="font-extrabold text-xs sm:text-[13px] text-[var(--ink-primary)] line-clamp-2 leading-tight group-hover:text-[#3A86FF] transition-colors">
                      {title}
                    </h3>
                    <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ink-muted)] truncate mt-0.5">
                      <span className="truncate">{author}</span>
                      <span className="text-[10px] font-extrabold text-[var(--ink-secondary)] shrink-0 ml-1 flex items-center gap-0.5">
                        <Eye className="w-2.5 h-2.5 text-[#8338EC]" strokeWidth={2.5} />
                        {views.toLocaleString()}
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* 8. KÊNH & TÁC GIẢ NỔI BẬT (Lướt sang ngang) */}
      {topAuthors.length > 0 && (
        <section className="flex flex-col gap-3 content-visibility-auto">
          <div className="flex items-center gap-1.5">
            <Mic2 className="w-4 h-4 text-[#3A86FF]" strokeWidth={2.5} />
            <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)] tracking-tight">
              Kênh &amp; Tác Giả Nổi Bật
            </h2>
          </div>

          <div
            data-testid="authors-horizontal-scroller"
            className="flex overflow-x-auto gap-3 py-1 px-0.5 pb-2 no-scrollbar flex-nowrap"
          >
            {topAuthors.map((author) => (
              <Link
                key={author.name}
                to={`/library?search=${encodeURIComponent(author.name)}`}
                className="w-56 sm:w-64 shrink-0 card-comic-sm p-3 flex items-center gap-2.5 text-left hover:bg-[var(--surface-accent-soft)] transition-colors cursor-pointer group"
              >
                <img
                  src={getOptimizedThumbnailUrl(author.sampleThumbnail, 'avatar')}
                  alt={author.name}
                  width={44}
                  height={44}
                  loading="lazy"
                  decoding="async"
                  onError={(e) => handleImageFallback(e, author.sampleThumbnail)}
                  className="w-11 h-11 rounded-xl object-cover border-2 border-[var(--border-ink)] shrink-0"
                />
                <div className="flex flex-col min-w-0 flex-1">
                  <span className="font-extrabold text-xs text-[var(--ink-primary)] truncate group-hover:text-[#3A86FF]">
                    {author.name}
                  </span>
                  <span className="text-[10px] font-bold text-[var(--ink-muted)] truncate mt-0.5">
                    {author.audioCount} bộ • {author.totalEpisodes} tập
                  </span>
                </div>
                <ChevronRight className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* 9. VỪA CÀY GẦN ĐÂY (Mặc định hiển thị 6 mục gần nhất, có nút Xem tất cả toàn bộ lịch sử) */}
      <section className="flex flex-col gap-3 content-visibility-auto">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <History className="w-4 h-4 text-[#3A86FF]" strokeWidth={2.5} />
            <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)] tracking-tight">
              Vừa Cày Gần Đây
            </h2>
            {history.length > 0 && (
              <span className="badge-comic badge-comic-yellow text-[9px] font-black">
                {history.length} bộ
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {history.length > HOME_RECENT_HISTORY_DEFAULT && (
              <button
                type="button"
                data-testid="home-toggle-all-history-btn"
                onClick={() => setShowAllHistory((prev) => !prev)}
                className="text-xs font-extrabold text-[#8338EC] hover:underline flex items-center gap-0.5 cursor-pointer"
              >
                <span>{showAllHistory ? 'Thu gọn' : 'Xem tất cả'}</span>
              </button>
            )}
            <Link
              to="/profile"
              aria-label="Xem hồ sơ và lịch sử nghe"
              className="text-xs font-extrabold text-[#3A86FF] hover:underline flex items-center gap-0.5 cursor-pointer"
            >
              <span>{history.length > HOME_RECENT_HISTORY_DEFAULT ? 'Hồ sơ' : 'Xem thêm'}</span>
              <ChevronRight className="w-4 h-4" />
            </Link>
          </div>
        </div>

        {history && history.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
            {(showAllHistory ? history : history.slice(0, HOME_RECENT_HISTORY_DEFAULT)).map((item) => (
              <Link
                key={`${item.audioId}-${item.episodeId}`}
                to={buildPlayerPath({ id: item.audioId, title: item.title })}
                className="flex flex-col gap-2 cursor-pointer group"
              >
                <div className="card-comic w-full aspect-[3/4] overflow-hidden relative card-comic-interactive">
                  <img
                    src={getOptimizedThumbnailUrl(item.thumbnailUrl, 'card')}
                    alt={item.title || 'Truyện Audio'}
                    width={360}
                    height={480}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => handleImageFallback(e, item.thumbnailUrl)}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />

                  <span className="absolute top-1.5 left-1.5 badge-comic badge-comic-yellow text-[8px] py-0 px-1.5 font-black text-[#111113]">
                    {formatEpisodeListTitle(
                      item.currentEpisodeTitle || item.episodeTitle || 'Tập 1',
                      item.currentEpisodeNumber
                    )}
                  </span>

                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 w-7 h-7 rounded-lg border-2 border-[#111113] bg-[#1D4ED8] text-white flex items-center justify-center shadow-comic-sm group-hover:scale-105"
                  >
                    <Play className="w-3 h-3 fill-current ml-0.5" strokeWidth={2.5} />
                  </span>

                  <span className="absolute bottom-1.5 left-1.5 right-1.5 badge-comic badge-comic-blue text-[8px] py-0 px-1.5 truncate font-mono font-bold text-center justify-center">
                    Mốc: {item.formattedPosition || '00:00:00'}
                  </span>
                </div>

                <div className="flex flex-col">
                  <h3 className="font-extrabold text-xs sm:text-[13px] text-[var(--ink-primary)] line-clamp-2 leading-tight group-hover:text-[#3A86FF] transition-colors">
                    {item.title || 'Truyện Audio'}
                  </h3>
                  <span className="text-[11px] font-semibold text-[var(--ink-secondary)] truncate mt-0.5">
                    {formatEpisodeListTitle(
                      item.currentEpisodeTitle || item.episodeTitle || 'Tập 1',
                      item.currentEpisodeNumber
                    )}{' '}
                    · {item.formattedPosition || '00:00:00'}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="card-comic p-4 flex items-center justify-between gap-3">
            <span className="text-xs font-semibold text-[var(--ink-secondary)]">
              Bạn chưa có lịch sử nghe gần đây. Chọn một bộ truyện bất kỳ để bắt đầu cày!
            </span>
            <Link
              to="/profile"
              className="btn-comic text-xs py-1.5 px-3 shrink-0"
            >
              Vào Hồ Sơ
            </Link>
          </div>
        )}
      </section>

      {/* 10. Tải App Android (APK) */}
      <ApkDownloadCard className="content-visibility-auto" />
    </div>
  );
};
