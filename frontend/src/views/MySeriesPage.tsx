'use client';

import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Edit3,
  Layers,
  Loader2,
  LogIn,
  Play,
  Plus,
  Trash2,
  Youtube,
} from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { useSeriesList, useSeriesMutations, useUnassignedAudios } from '@/hooks/useSeries';
import { SeriesBuilderModal } from '@/components/series/SeriesBuilderModal';
import { toast } from '@/components/ui/Toast';
import { formatDuration } from '@/lib/utils';
import { AudioItem } from '@/types';

export const MySeriesPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, isInitialized } = useAuthStore();
  const isLoggedIn = Boolean(user && !user.isGuest);

  const { data: mySeriesData, isLoading: isLoadingSeries } = useSeriesList(
    { my: true, all: true },
    isLoggedIn
  );
  const { data: unassignedAudios = [], isLoading: isLoadingUnassigned } = useUnassignedAudios(
    '',
    isLoggedIn
  );
  const { deleteSeries } = useSeriesMutations();

  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingSeriesId, setEditingSeriesId] = useState<number | null>(null);
  const [preselectedAudio, setPreselectedAudio] = useState<AudioItem | null>(null);

  const mySeries = mySeriesData?.items || [];

  const handleOpenCreate = (seedAudio: AudioItem | null = null) => {
    setEditingSeriesId(null);
    setPreselectedAudio(seedAudio);
    setBuilderOpen(true);
  };

  const handleOpenEdit = (seriesId: number) => {
    setPreselectedAudio(null);
    setEditingSeriesId(seriesId);
    setBuilderOpen(true);
  };

  const handleDelete = async (seriesId: number, title: string) => {
    if (!window.confirm(`Xóa bộ truyện "${title}"? Các video gốc đã import vẫn được giữ nguyên.`)) {
      return;
    }
    try {
      await deleteSeries.mutateAsync(seriesId);
      toast.success('Đã xóa bộ truyện');
    } catch (err: unknown) {
      toast.error((err as Error)?.message || 'Không thể xóa bộ truyện');
    }
  };

  if (isInitialized && !isLoggedIn) {
    return (
      <div className="w-full max-w-4xl mx-auto px-4 py-12 flex flex-col items-center text-center gap-4">
        <div className="card-comic p-6 max-w-md w-full flex flex-col items-center gap-3">
          <Layers className="w-10 h-10 text-[#8338EC]" />
          <h1 className="font-comic font-extrabold text-lg uppercase">Bộ Truyện Của Tôi</h1>
          <p className="text-xs font-semibold text-[var(--ink-muted)]">
            Vui lòng đăng nhập để gom các video YouTube bạn đã nhập thành bộ truyện nhiều tập và sắp xếp thứ tự.
          </p>
          <button
            type="button"
            onClick={() => navigate('/login')}
            className="btn-comic btn-comic-yellow px-5 py-2 text-xs flex items-center gap-1.5"
          >
            <LogIn className="w-4 h-4" />
            <span>Đăng nhập ngay</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-6xl mx-auto px-4 md:px-6 flex flex-col gap-5 pb-32 pt-3 fade-in-comic">
      {/* Header + Quick Switch */}
      <div className="card-comic p-4 bg-[#FFE600] text-[#111113] border-2 border-[#111113] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl border-2 border-[#111113] bg-white flex items-center justify-center shadow-comic-sm shrink-0">
            <Layers className="w-5 h-5 text-[#8338EC]" strokeWidth={2.5} />
          </div>
          <div>
            <h1 className="font-comic font-extrabold text-base md:text-lg uppercase tracking-tight">
              Bộ Truyện Của Tôi
            </h1>
            <p className="text-xs font-bold text-[#111113]/80">
              Gom nhiều video YouTube bạn đã nhập thành 1 bộ truyện & sắp xếp thứ tự từng tập.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Link to="/upload" className="btn-comic btn-comic-white px-3 py-2 text-xs flex items-center gap-1.5">
            <Youtube className="w-4 h-4 text-[#E63946]" />
            <span>Nhập link YouTube</span>
          </Link>
          <button
            type="button"
            onClick={() => handleOpenCreate(null)}
            className="btn-comic btn-comic-blue px-4 py-2 text-xs flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Tạo bộ truyện mới</span>
          </button>
        </div>
      </div>

      {/* Existing Series List */}
      <section className="flex flex-col gap-3">
        <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)]">
          Bộ truyện đã tạo ({mySeries.length})
        </h2>

        {isLoadingSeries ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs font-bold text-[var(--ink-muted)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Đang tải danh sách bộ truyện...</span>
          </div>
        ) : mySeries.length === 0 ? (
          <div className="card-comic p-6 text-center flex flex-col items-center gap-2">
            <p className="text-sm font-extrabold text-[var(--ink-primary)]">
              Bạn chưa tạo bộ truyện nào
            </p>
            <p className="text-xs font-semibold text-[var(--ink-muted)]">
              Hãy nhập các tập video YouTube rồi bấm &quot;Tạo bộ truyện mới&quot; để gom chúng lại theo thứ tự.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {mySeries.map((series) => (
              <div key={series.id} className="card-comic p-3 flex flex-col gap-3">
                <div className="flex gap-3">
                  <Link
                    to={`/series/${series.id}`}
                    className="w-20 h-24 rounded-lg overflow-hidden border-2 border-[var(--border-ink)] shrink-0 bg-black/10"
                  >
                    <img
                      src={series.thumbnailUrl || '/wavelink-icon.png'}
                      alt={series.title}
                      className="w-full h-full object-cover"
                    />
                  </Link>
                  <div className="flex-1 min-w-0 flex flex-col justify-between">
                    <div>
                      <Link
                        to={`/series/${series.id}`}
                        className="font-extrabold text-sm text-[var(--ink-primary)] hover:text-[#3A86FF] line-clamp-2 leading-snug"
                      >
                        {series.title}
                      </Link>
                      <p className="text-[11px] font-semibold text-[var(--ink-muted)] truncate mt-0.5">
                        {series.author || 'YouTube'} · {series.categoryName || 'Chung'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                      <span className="badge-comic badge-comic-purple text-[9px] py-0 px-1.5">
                        {series.totalParts} PHẦN
                      </span>
                      <span className="badge-comic badge-comic-yellow text-[9px] py-0 px-1.5 text-[#111113]">
                        {series.totalEpisodes} TẬP
                      </span>
                      <span className="badge-comic badge-comic-blue text-[9px] py-0 px-1.5">
                        {formatDuration(series.totalDurationSeconds)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-ink)]/20">
                  <Link
                    to={`/series/${series.id}`}
                    className="btn-comic btn-comic-yellow px-3 py-1.5 text-xs flex items-center gap-1"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Nghe bộ</span>
                  </Link>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(series.id)}
                      className="btn-comic btn-comic-white px-2.5 py-1.5 text-xs flex items-center gap-1"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Sắp xếp / Sửa</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(series.id, series.title)}
                      className="btn-comic bg-[#E63946] text-white p-1.5"
                      title="Xóa bộ truyện"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Unassigned Audios */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-comic font-extrabold text-sm uppercase text-[var(--ink-primary)]">
            Video bạn đã nhập nhưng chưa gom ({unassignedAudios.length})
          </h2>
        </div>

        {isLoadingUnassigned ? (
          <div className="py-6 flex items-center gap-2 text-xs text-[var(--ink-muted)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Đang tải...</span>
          </div>
        ) : unassignedAudios.length === 0 ? (
          <p className="text-xs font-semibold text-[var(--ink-muted)]">
            Tất cả video bạn nhập đều đã được gom vào bộ truyện, hoặc bạn chưa nhập video nào.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {unassignedAudios.map((audio) => (
              <div
                key={audio.id}
                className="card-comic p-2.5 flex items-center gap-2.5 bg-[var(--surface-card)]"
              >
                <img
                  src={audio.thumbnailUrl || '/wavelink-icon.png'}
                  alt={audio.title}
                  className="w-12 h-12 rounded-lg object-cover border border-[var(--border-ink)] shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-extrabold text-[var(--ink-primary)] line-clamp-1">
                    {audio.title}
                  </p>
                  <p className="text-[10px] font-semibold text-[var(--ink-muted)] truncate">
                    {formatDuration(audio.totalDurationSeconds)} · {audio.totalEpisodes} tập
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenCreate(audio)}
                  className="btn-comic btn-comic-yellow px-2.5 py-1.5 text-[10px] shrink-0"
                  title="Tạo bộ truyện từ video này"
                >
                  Gom bộ
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <SeriesBuilderModal
        isOpen={builderOpen}
        onClose={() => setBuilderOpen(false)}
        editingSeriesId={editingSeriesId}
        isAdmin={user?.role === 'ADMIN'}
        preselectedAudio={preselectedAudio}
      />
    </div>
  );
};
