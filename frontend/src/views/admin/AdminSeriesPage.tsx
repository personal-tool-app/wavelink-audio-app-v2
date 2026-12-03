'use client';

import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Crown,
  Edit3,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  Play,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { AdminTabs } from './AdminTabs';
import { useSeriesList, useSeriesMutations } from '@/hooks/useSeries';
import { SeriesBuilderModal } from '@/components/series/SeriesBuilderModal';
import { toast } from '@/components/ui/Toast';
import { formatDuration } from '@/lib/utils';

export const AdminSeriesPage: React.FC = () => {
  const [search, setSearch] = useState('');
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingSeriesId, setEditingSeriesId] = useState<number | null>(null);

  const { data, isLoading } = useSeriesList({ search, status: 'all', all: true });
  const { updateSeries, deleteSeries } = useSeriesMutations();
  const items = data?.items || [];

  const handleToggleStatus = async (id: number, currentStatus?: string) => {
    const next = currentStatus === 'HIDDEN' ? 'ACTIVE' : 'HIDDEN';
    try {
      await updateSeries.mutateAsync({ id, payload: { status: next } });
      toast.success(next === 'ACTIVE' ? 'Đã hiển thị bộ truyện' : 'Đã ẩn bộ truyện');
    } catch {
      toast.error('Không thể cập nhật trạng thái');
    }
  };

  const handleToggleVip = async (id: number, currentVip?: boolean) => {
    try {
      await updateSeries.mutateAsync({ id, payload: { isVipOnly: !currentVip } });
      toast.success(!currentVip ? 'Đã bật VIP cho bộ truyện' : 'Đã tắt VIP cho bộ truyện');
    } catch {
      toast.error('Không thể cập nhật VIP');
    }
  };

  const handleDelete = async (id: number, title: string) => {
    if (!window.confirm(`Xóa bộ truyện "${title}"? Video gốc vẫn được giữ nguyên.`)) return;
    try {
      await deleteSeries.mutateAsync(id);
      toast.success('Đã xóa bộ truyện');
    } catch {
      toast.error('Không thể xóa bộ truyện');
    }
  };

  return (
    <div className="w-full max-w-7xl mx-auto px-4 md:px-6 pb-28 pt-2">
      <AdminTabs activeTab="series" />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2">
          <Layers className="w-5 h-5 text-[#8338EC]" />
          <h1 className="font-comic font-extrabold text-base md:text-lg uppercase text-[var(--ink-primary)]">
            Quản lý Bộ Truyện ({items.length})
          </h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm bộ truyện, tác giả..."
              className="input-comic pl-8 py-1.5 text-xs w-56"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingSeriesId(null);
              setBuilderOpen(true);
            }}
            className="btn-comic btn-comic-yellow px-3.5 py-2 text-xs flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Tạo Bộ Truyện</span>
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="py-12 flex items-center justify-center gap-2 text-xs font-bold text-[var(--ink-muted)]">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>Đang tải danh sách bộ truyện...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="card-comic p-8 text-center text-xs font-bold text-[var(--ink-muted)]">
          Chưa có bộ truyện nào. Bấm &quot;Tạo Bộ Truyện&quot; để gom các video YouTube thành bộ.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {items.map((s) => (
            <div key={s.id} className="card-comic p-3 flex flex-col gap-3">
              <div className="flex gap-3">
                <img
                  src={s.thumbnailUrl || '/wavelink-icon.png'}
                  alt={s.title}
                  className="w-16 h-20 rounded-lg object-cover border-2 border-[var(--border-ink)] shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-1">
                    <Link
                      to={`/series/${s.id}`}
                      className="font-extrabold text-sm text-[var(--ink-primary)] hover:text-[#3A86FF] line-clamp-2"
                    >
                      {s.title}
                    </Link>
                    {s.status === 'HIDDEN' && (
                      <span className="badge-comic bg-black/20 text-[9px] py-0 px-1.5 shrink-0">
                        ẨN
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-semibold text-[var(--ink-muted)] truncate mt-0.5">
                    {s.author || 'YouTube'} · ID #{s.id}
                  </p>
                  <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                    <span className="badge-comic badge-comic-purple text-[9px] py-0 px-1.5">
                      {s.totalParts} PHẦN
                    </span>
                    <span className="badge-comic badge-comic-yellow text-[9px] py-0 px-1.5 text-[#111113]">
                      {s.totalEpisodes} TẬP
                    </span>
                    <span className="badge-comic badge-comic-blue text-[9px] py-0 px-1.5">
                      {formatDuration(s.totalDurationSeconds)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-[var(--border-ink)]/20 flex-wrap">
                <div className="flex items-center gap-1">
                  <Link
                    to={`/series/${s.id}`}
                    className="btn-comic btn-comic-white p-1.5"
                    title="Mở trang phát"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => handleToggleVip(s.id, s.isVipOnly)}
                    className={`btn-comic p-1.5 ${
                      s.isVipOnly ? 'bg-[#8338EC] text-white' : 'btn-comic-white'
                    }`}
                    title={s.isVipOnly ? 'Đang bật VIP' : 'Bật VIP'}
                  >
                    <Crown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleStatus(s.id, s.status)}
                    className="btn-comic btn-comic-white p-1.5"
                    title={s.status === 'HIDDEN' ? 'Hiển thị lại' : 'Ẩn bộ truyện'}
                  >
                    {s.status === 'HIDDEN' ? (
                      <EyeOff className="w-3.5 h-3.5 text-[#E63946]" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSeriesId(s.id);
                      setBuilderOpen(true);
                    }}
                    className="btn-comic btn-comic-yellow px-2.5 py-1 text-[11px] flex items-center gap-1"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Sửa / Xếp tập</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(s.id, s.title)}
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

      <SeriesBuilderModal
        isOpen={builderOpen}
        onClose={() => setBuilderOpen(false)}
        editingSeriesId={editingSeriesId}
        isAdmin
      />
    </div>
  );
};
