'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Crown,
  Edit3,
  Headphones,
  Layers,
  Lock,
  Pause,
  Play,
  Repeat,
  Search,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSeriesDetail } from '@/hooks/useSeries';
import { usePlayerStore } from '@/stores/playerStore';
import { useAuthStore } from '@/stores/authStore';
import { Equalizer } from '@/components/ui/Equalizer';
import { Slider } from '@/components/ui/Slider';
import { SeriesBuilderModal } from '@/components/series/SeriesBuilderModal';
import { PlayerSkeleton } from '@/components/common/Skeletons';
import { toast } from '@/components/ui/Toast';
import { formatDuration, formatTime, handleImageFallback } from '@/lib/utils';
import { AudioItem, Episode, SeriesItem } from '@/types';

export const SeriesPlayerPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const { data: series, isLoading, isError } = useSeriesDetail(id);

  const {
    currentAudio,
    currentEpisode,
    currentSeries,
    isPlaying,
    currentTime,
    duration,
    autoPlayNext,
    playSeries,
    togglePlay,
    seekTo,
    nextEpisode,
    prevEpisode,
    toggleAutoPlayNext,
  } = usePlayerStore(
    useShallow((s) => ({
      currentAudio: s.currentAudio,
      currentEpisode: s.currentEpisode,
      currentSeries: s.currentSeries,
      isPlaying: s.isPlaying,
      currentTime: s.currentTime,
      duration: s.duration,
      autoPlayNext: s.autoPlayNext,
      playSeries: s.playSeries,
      togglePlay: s.togglePlay,
      seekTo: s.seekTo,
      nextEpisode: s.nextEpisode,
      prevEpisode: s.prevEpisode,
      toggleAutoPlayNext: s.toggleAutoPlayNext,
    }))
  );

  const [epSearch, setEpSearch] = useState('');
  const [expandedAudioIds, setExpandedAudioIds] = useState<Set<number>>(new Set());
  const [builderOpen, setBuilderOpen] = useState(false);

  const orderedItems = useMemo(
    () =>
      (series?.items || [])
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .filter((it): it is SeriesItem & { audio: AudioItem } => Boolean(it.audio)),
    [series?.items]
  );

  const isThisSeriesLoaded = Boolean(series && currentSeries?.id === series.id);
  const canEdit = Boolean(
    user && !user.isGuest && series && (user.role === 'ADMIN' || user.id === series.createdBy)
  );

  // Auto-expand only the active or resume part for Case 2 (multi-episode video)
  useEffect(() => {
    if (!series) return;
    const activeId =
      (isThisSeriesLoaded ? currentAudio?.id : undefined) ||
      series.currentAudioId ||
      orderedItems[0]?.audioId;
    if (activeId) {
      setExpandedAudioIds((prev) => {
        if (prev.has(activeId)) return prev;
        const next = new Set(prev);
        next.add(activeId);
        return next;
      });
    }
  }, [series, isThisSeriesLoaded, currentAudio?.id, orderedItems]);

  const filteredItems = useMemo(() => {
    const q = epSearch.trim().toLowerCase();
    if (!q) return orderedItems;
    return orderedItems.filter((it) => {
      const partLabel = `tập ${it.sortOrder} phần ${it.sortOrder}`.toLowerCase();
      const titleMatch =
        (it.customTitle || '').toLowerCase().includes(q) ||
        it.audio.title.toLowerCase().includes(q);
      const epMatch = (it.audio.episodes || []).some((ep) =>
        ep.title.toLowerCase().includes(q)
      );
      return partLabel.includes(q) || titleMatch || epMatch;
    });
  }, [orderedItems, epSearch]);

  const toggleGroup = (audioId: number) => {
    setExpandedAudioIds((prev) => {
      const next = new Set(prev);
      if (next.has(audioId)) next.delete(audioId);
      else next.add(audioId);
      return next;
    });
  };

  const handlePlayItem = (item: SeriesItem, ep?: Episode | null) => {
    if (!series) return;
    const targetEp =
      ep ||
      (item.audio?.episodes && item.audio.episodes.length > 0 ? item.audio.episodes[0] : null);
    if (
      isThisSeriesLoaded &&
      currentAudio?.id === item.audioId &&
      (!targetEp || currentEpisode?.id === targetEp.id)
    ) {
      togglePlay();
      return;
    }
    playSeries(series, item.audioId, targetEp, undefined);
  };

  if (isLoading) {
    return <PlayerSkeleton />;
  }

  if (isError || !series) {
    return (
      <div className="w-full max-w-3xl mx-auto px-4 py-12 text-center">
        <div className="card-comic p-6 flex flex-col items-center gap-3">
          <Layers className="w-10 h-10 text-[#E63946]" />
          <h1 className="font-comic font-extrabold text-lg">Không tìm thấy bộ truyện</h1>
          <button
            type="button"
            onClick={() => navigate('/home')}
            className="btn-comic btn-comic-yellow px-4 py-2 text-xs"
          >
            Về Trang chủ
          </button>
        </div>
      </div>
    );
  }

  const seriesProgressPct = Math.min(100, Math.round(series.progressPercent || 0));

  return (
    <div className="w-full max-w-5xl mx-auto px-4 md:px-6 flex flex-col gap-4 pb-36 pt-3 fade-in-comic">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="btn-comic btn-comic-white px-3 py-1.5 text-xs flex items-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Quay lại</span>
        </button>

        {canEdit && (
          <button
            type="button"
            onClick={() => setBuilderOpen(true)}
            className="btn-comic btn-comic-yellow px-3 py-1.5 text-xs flex items-center gap-1.5"
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>Sắp xếp / Sửa bộ</span>
          </button>
        )}
      </div>

      {/* Hero Series Card */}
      <div className="card-comic p-4 md:p-5 flex flex-col md:flex-row gap-4 md:gap-6">
        <div className="w-36 sm:w-44 aspect-[3/4] rounded-xl overflow-hidden border-2 border-[var(--border-ink)] shrink-0 mx-auto md:mx-0 relative shadow-comic-sm">
          <img
            src={series.thumbnailUrl || '/wavelink-icon.png'}
            alt={series.title}
            onError={(e) => handleImageFallback(e, series.thumbnailUrl)}
            className="w-full h-full object-cover"
          />
          {series.isVipOnly && (
            <span className="absolute top-2 left-2 badge-comic bg-[#8338EC] text-white text-[10px] py-0.5 px-2 flex items-center gap-1">
              <Crown className="w-3 h-3" /> VIP
            </span>
          )}
        </div>

        <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="badge-comic badge-comic-purple text-[10px]">BỘ TRUYỆN</span>
              {series.categoryName && (
                <span className="badge-comic badge-comic-blue text-[10px]">
                  {series.categoryName}
                </span>
              )}
              <span className="badge-comic badge-comic-yellow text-[10px] text-[#111113]">
                {series.totalParts} PHẦN · {series.totalEpisodes} TẬP
              </span>
            </div>

            <h1 className="font-comic font-extrabold text-xl md:text-2xl text-[var(--ink-primary)] leading-tight">
              {series.title}
            </h1>

            <p className="text-xs font-bold text-[var(--ink-muted)] flex items-center gap-2">
              <span>{series.author || 'YouTube Creator'}</span>
              <span>·</span>
              <span>Tổng thời lượng: {formatDuration(series.totalDurationSeconds)}</span>
            </p>

            {series.description && (
              <p className="text-xs text-[var(--ink-secondary)] line-clamp-3 leading-relaxed">
                {series.description}
              </p>
            )}
          </div>

          {/* Series Progress & Main CTA */}
          <div className="flex flex-col gap-2.5 pt-2 border-t border-[var(--border-ink)]/15">
            {seriesProgressPct > 0 && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px] font-bold">
                  <span className="text-[var(--ink-muted)]">
                    Tiến độ toàn bộ ({series.currentPartNumber ? `Đang ở Phần ${series.currentPartNumber}` : 'Đã nghe'})
                  </span>
                  <span className="font-mono font-black text-[#3A86FF]">{seriesProgressPct}%</span>
                </div>
                <div className="w-full h-2 rounded-full bg-[var(--surface-muted)] overflow-hidden border border-[var(--border-ink)]/30">
                  <div
                    className="h-full bg-[#3A86FF] transition-all"
                    style={{ width: `${seriesProgressPct}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                disabled={orderedItems.length === 0}
                onClick={() => {
                  if (isThisSeriesLoaded) {
                    togglePlay();
                  } else {
                    playSeries(series);
                  }
                }}
                className="btn-comic btn-comic-yellow px-5 py-2.5 text-sm flex items-center gap-2"
              >
                {isThisSeriesLoaded && isPlaying ? (
                  <>
                    <Pause className="w-4 h-4 fill-current" />
                    <span>Tạm dừng</span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" />
                    <span>
                      {series.currentPartNumber && series.currentPartNumber > 1
                        ? `Nghe tiếp (Phần ${series.currentPartNumber})`
                        : seriesProgressPct > 0
                          ? 'Nghe tiếp'
                          : 'Nghe từ Tập 1'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Inline Active Player Bar for this Series */}
      {isThisSeriesLoaded && currentAudio && (
        <div className="card-comic p-3.5 bg-[var(--surface-elevated)] flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Headphones className="w-4 h-4 text-[#3A86FF] shrink-0" />
              <span className="text-xs font-extrabold truncate text-[var(--ink-primary)]">
                Đang phát: Phần {currentAudio.seriesOrder || 1} —{' '}
                {currentEpisode?.title || currentAudio.title}
              </span>
            </div>
            <span className="font-mono text-[11px] font-bold text-[var(--ink-muted)] shrink-0">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>

          <Slider
            value={currentTime}
            max={Math.max(1, duration)}
            onChange={(e) => seekTo(Number(e.target.value))}
            aria-label="Thanh tua bộ truyện"
          />

          <div className="flex items-center justify-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={prevEpisode}
              className="btn-comic btn-comic-white p-2"
              title="Tập trước"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              className="btn-comic btn-comic-yellow px-5 py-2 flex items-center gap-1.5 text-xs"
            >
              {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
              <span>{isPlaying ? 'Tạm dừng' : 'Phát'}</span>
            </button>
            <button
              type="button"
              onClick={nextEpisode}
              className="btn-comic btn-comic-white p-2"
              title="Tập kế tiếp"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              type="button"
              data-testid="series-autoplay-toggle-btn"
              aria-pressed={autoPlayNext}
              onClick={() => {
                const nextVal = toggleAutoPlayNext();
                toast.info(
                  nextVal
                    ? 'Đã bật Tự động chuyển tập & chuyển phần trong bộ truyện'
                    : 'Đã tắt Tự động chuyển tập'
                );
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-black transition-colors cursor-pointer ${
                autoPlayNext
                  ? 'bg-[#2A9D8F]/15 text-[#2A9D8F] border-[#2A9D8F]/50'
                  : 'bg-[var(--surface-muted)] text-[var(--ink-muted)] border-[var(--border-ink)]/25'
              }`}
              title={autoPlayNext ? 'Tự động chuyển tập/phần: Bật' : 'Tự động chuyển tập/phần: Tắt'}
            >
              <Repeat className="w-3.5 h-3.5 shrink-0" />
              <span>Tự chuyển tập: {autoPlayNext ? 'Bật' : 'Tắt'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Adaptive Episode List */}
      <section className="card-comic p-4 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)]">
            Danh sách tập ({orderedItems.length} phần)
          </h2>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={epSearch}
              onChange={(e) => setEpSearch(e.target.value)}
              placeholder="Tìm số tập hoặc tên phần..."
              className="input-comic pl-8 py-1.5 text-xs"
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          {filteredItems.map((item) => {
            const episodes = item.audio.episodes || [];
            const isMultiEp = episodes.length >= 2;
            const displayLabel =
              item.customTitle?.trim() || item.audio.title;
            const isActiveAudio = isThisSeriesLoaded && currentAudio?.id === item.audioId;

            // CASE 1: 1 Video = 1 Episode (Flat row, single tap to play)
            if (!isMultiEp) {
              const singleEp = episodes[0] || null;
              const isLocked = Boolean(singleEp?.isLocked);
              const epPct = Math.round(singleEp?.progressPercent || item.audio.progressPercent || 0);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handlePlayItem(item, singleEp)}
                  className={`w-full text-left p-3 rounded-xl border-2 transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                    isActiveAudio
                      ? 'border-[#3A86FF] bg-[#3A86FF]/10'
                      : 'border-[var(--border-ink)]/30 bg-[var(--surface-elevated)] hover:border-[var(--border-ink)]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="w-8 h-8 rounded-lg border-2 border-[var(--border-ink)] bg-[#FFE600] text-[#111113] font-mono text-xs font-black flex items-center justify-center shrink-0">
                      {item.sortOrder}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs sm:text-sm font-extrabold text-[var(--ink-primary)] line-clamp-1">
                        {displayLabel}
                      </p>
                      <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--ink-muted)] mt-0.5">
                        <span>{formatDuration(item.audio.totalDurationSeconds)}</span>
                        {epPct > 0 && (
                          <span className="text-[#3A86FF] font-bold">· Đã nghe {epPct}%</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 flex items-center gap-2">
                    {isLocked ? (
                      <Lock className="w-4 h-4 text-[#8338EC]" />
                    ) : isActiveAudio && isPlaying ? (
                      <Equalizer isPlaying />
                    ) : (
                      <Play className="w-4 h-4 text-[var(--ink-primary)]" />
                    )}
                  </div>
                </button>
              );
            }

            // CASE 2: 1 Long Video = Multiple Logical Episodes (Collapsible Part Group)
            const isExpanded = expandedAudioIds.has(item.audioId) || epSearch.trim().length > 0;
            return (
              <div
                key={item.id}
                className={`rounded-xl border-2 overflow-hidden ${
                  isActiveAudio ? 'border-[#3A86FF]' : 'border-[var(--border-ink)]/40'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleGroup(item.audioId)}
                  className="w-full text-left p-3 bg-[var(--surface-muted)] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="px-2 py-1 rounded-lg border border-[var(--border-ink)] bg-[#FFE600] text-[#111113] font-mono text-[11px] font-black shrink-0">
                      Phần {item.sortOrder}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs sm:text-sm font-extrabold text-[var(--ink-primary)] line-clamp-1">
                        {displayLabel}
                      </p>
                      <p className="text-[10px] font-semibold text-[var(--ink-muted)]">
                        {episodes.length} đoạn · {formatDuration(item.audio.totalDurationSeconds)}
                      </p>
                    </div>
                  </div>
                  {isExpanded ? (
                    <ChevronDown className="w-4 h-4 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 shrink-0" />
                  )}
                </button>

                {isExpanded && (
                  <div className="p-2 flex flex-col gap-1.5 bg-[var(--surface-card)]">
                    {episodes.map((ep) => {
                      const isActiveEp = isActiveAudio && currentEpisode?.id === ep.id;
                      const epPct = Math.round(ep.progressPercent || 0);
                      return (
                        <button
                          key={ep.id}
                          type="button"
                          onClick={() => handlePlayItem(item, ep)}
                          className={`w-full text-left px-3 py-2 rounded-lg border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            isActiveEp
                              ? 'border-[#3A86FF] bg-[#3A86FF]/10'
                              : 'border-transparent hover:bg-[var(--surface-muted)]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-[var(--ink-primary)] line-clamp-1">
                              {ep.title}
                            </p>
                            {epPct > 0 && (
                              <p className="text-[10px] font-bold text-[#3A86FF]">
                                Đã nghe {epPct}%
                              </p>
                            )}
                          </div>
                          <div className="shrink-0">
                            {ep.isLocked ? (
                              <Lock className="w-3.5 h-3.5 text-[#8338EC]" />
                            ) : isActiveEp && isPlaying ? (
                              <Equalizer isPlaying />
                            ) : (
                              <Play className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <SeriesBuilderModal
        isOpen={builderOpen}
        onClose={() => setBuilderOpen(false)}
        editingSeriesId={series.id}
        isAdmin={user?.role === 'ADMIN'}
      />
    </div>
  );
};
