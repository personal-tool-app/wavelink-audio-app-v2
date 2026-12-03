'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Crown,
  GripVertical,
  Layers,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { toast } from '@/components/ui/Toast';
import { useCategories } from '@/hooks/useCategories';
import { useSeriesDetail, useSeriesMutations, useUnassignedAudios } from '@/hooks/useSeries';
import { AudioItem, Series } from '@/types';
import { formatDuration } from '@/lib/utils';

interface DraftSeriesItem {
  audioId: number;
  audio: AudioItem;
  customTitle: string;
}

export interface SeriesBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  editingSeriesId?: number | null;
  isAdmin?: boolean;
  preselectedAudio?: AudioItem | null;
  onSaved?: (series: Series) => void;
}

/**
 * Extracts natural episode/part number from a video title for smart auto-sorting.
 */
function extractPartOrderNumber(title: string): number {
  const match = title.match(
    /(?:tập|tap|phần|phan|chương|chuong|quyển|quyen|hồi|hoi|ep(?:isode)?|part|p\.?|#)\s*(\d+)/iu
  );
  if (match && match[1]) {
    const n = parseInt(match[1], 10);
    if (Number.isFinite(n)) return n;
  }
  const trailing = title.match(/(\d+)\s*$/);
  if (trailing && trailing[1]) {
    const n = parseInt(trailing[1], 10);
    if (Number.isFinite(n)) return n;
  }
  return Number.MAX_SAFE_INTEGER;
}

export const SeriesBuilderModal: React.FC<SeriesBuilderModalProps> = ({
  isOpen,
  onClose,
  editingSeriesId = null,
  isAdmin = false,
  preselectedAudio = null,
  onSaved,
}) => {
  const isEditing = Boolean(editingSeriesId);
  const { data: categories = [] } = useCategories();
  const { data: detailSeries, isLoading: isLoadingDetail } = useSeriesDetail(
    isOpen && editingSeriesId ? editingSeriesId : undefined
  );
  const [searchQuery, setSearchQuery] = useState('');
  const { data: unassignedAudios = [], isLoading: isLoadingUnassigned } = useUnassignedAudios(
    searchQuery,
    isOpen
  );
  const { createSeries, updateSeries, addItems, removeItem, reorderItems } = useSeriesMutations();

  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [categoryId, setCategoryId] = useState<number>(0);
  const [description, setDescription] = useState('');
  const [thumbnailUrl, setThumbnailUrl] = useState('');
  const [isVipOnly, setIsVipOnly] = useState(false);
  const [draftItems, setDraftItems] = useState<DraftSeriesItem[]>([]);
  const [initialAudioIds, setInitialAudioIds] = useState<number[]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Reset form when opening create vs edit
  useEffect(() => {
    if (!isOpen) return;
    if (!isEditing) {
      setTitle('');
      setAuthor(preselectedAudio?.author || '');
      setCategoryId(preselectedAudio?.categoryId || categories[0]?.id || 0);
      setDescription('');
      setThumbnailUrl(preselectedAudio?.thumbnailUrl || '');
      setIsVipOnly(false);
      setDraftItems(
        preselectedAudio
          ? [{ audioId: preselectedAudio.id, audio: preselectedAudio, customTitle: '' }]
          : []
      );
      setInitialAudioIds([]);
    }
  }, [isOpen, isEditing, preselectedAudio, categories]);

  // Populate from detailSeries when editing
  useEffect(() => {
    if (!isOpen || !isEditing || !detailSeries) return;
    setTitle(detailSeries.title || '');
    setAuthor(detailSeries.author || '');
    setCategoryId(detailSeries.categoryId || categories[0]?.id || 0);
    setDescription(detailSeries.description || '');
    setThumbnailUrl(detailSeries.thumbnailUrl || '');
    setIsVipOnly(Boolean(detailSeries.isVipOnly));
    const ordered = (detailSeries.items || [])
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((it) => Boolean(it.audio))
      .map((it) => ({
        audioId: it.audioId,
        audio: it.audio!,
        customTitle: it.customTitle || '',
      }));
    setDraftItems(ordered);
    setInitialAudioIds(ordered.map((d) => d.audioId));
  }, [isOpen, isEditing, detailSeries, categories]);

  const selectedIds = useMemo(() => new Set(draftItems.map((d) => d.audioId)), [draftItems]);

  const availableAudios = useMemo(
    () => unassignedAudios.filter((a) => !selectedIds.has(a.id)),
    [unassignedAudios, selectedIds]
  );

  const handleAddAudio = (audio: AudioItem) => {
    setDraftItems((prev) => {
      if (prev.some((d) => d.audioId === audio.id)) return prev;
      const next = [...prev, { audioId: audio.id, audio, customTitle: '' }];
      if (prev.length === 0) {
        if (!author && audio.author) setAuthor(audio.author);
        if (!thumbnailUrl && audio.thumbnailUrl) setThumbnailUrl(audio.thumbnailUrl);
        if (!categoryId && audio.categoryId) setCategoryId(audio.categoryId);
      }
      return next;
    });
  };

  const handleRemoveAudio = (audioId: number) => {
    setDraftItems((prev) => prev.filter((d) => d.audioId !== audioId));
  };

  const moveItem = (fromIdx: number, toIdx: number) => {
    setDraftItems((prev) => {
      if (fromIdx < 0 || fromIdx >= prev.length || toIdx < 0 || toIdx >= prev.length) return prev;
      if (fromIdx === toIdx) return prev;
      const copy = prev.slice();
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
  };

  const handleAutoSortByTitle = () => {
    setDraftItems((prev) =>
      prev.slice().sort((a, b) => {
        const na = extractPartOrderNumber(a.customTitle || a.audio.title);
        const nb = extractPartOrderNumber(b.customTitle || b.audio.title);
        if (na !== nb) return na - nb;
        return a.audio.title.localeCompare(b.audio.title, 'vi');
      })
    );
    toast.info('Đã tự động sắp xếp theo số tập trong tiêu đề');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      toast.error('Vui lòng nhập tên bộ truyện');
      return;
    }
    if (!isEditing && draftItems.length === 0) {
      toast.error('Vui lòng chọn ít nhất 1 video để tạo bộ truyện');
      return;
    }

    setIsSaving(true);
    try {
      if (!isEditing) {
        const created = await createSeries.mutateAsync({
          title: cleanTitle,
          author: author.trim(),
          categoryId: categoryId || 0,
          description: description.trim(),
          thumbnailUrl: thumbnailUrl.trim(),
          isVipOnly: isAdmin ? isVipOnly : false,
          items: draftItems.map((it, idx) => ({
            audioId: it.audioId,
            sortOrder: idx + 1,
            customTitle: it.customTitle.trim(),
          })),
        });
        toast.success(`Đã tạo bộ truyện "${created.title}" (${draftItems.length} phần)`);
        onSaved?.(created);
        onClose();
      } else if (editingSeriesId) {
        const updated = await updateSeries.mutateAsync({
          id: editingSeriesId,
          payload: {
            title: cleanTitle,
            author: author.trim(),
            categoryId: categoryId || 0,
            description: description.trim(),
            thumbnailUrl: thumbnailUrl.trim(),
            ...(isAdmin ? { isVipOnly } : {}),
          },
        });

        const currentIds = new Set(draftItems.map((d) => d.audioId));
        const initialSet = new Set(initialAudioIds);

        const toRemove = initialAudioIds.filter((id) => !currentIds.has(id));
        for (const aid of toRemove) {
          await removeItem.mutateAsync({ seriesId: editingSeriesId, audioId: aid });
        }

        const toAdd = draftItems
          .filter((d) => !initialSet.has(d.audioId))
          .map((d) => ({ audioId: d.audioId, customTitle: d.customTitle.trim() }));
        if (toAdd.length > 0) {
          await addItems.mutateAsync({ seriesId: editingSeriesId, items: toAdd });
        }

        if (draftItems.length > 0) {
          await reorderItems.mutateAsync({
            seriesId: editingSeriesId,
            items: draftItems.map((d, idx) => ({
              audioId: d.audioId,
              sortOrder: idx + 1,
              customTitle: d.customTitle.trim(),
            })),
          });
        }

        toast.success('Đã cập nhật bộ truyện và thứ tự tập');
        onSaved?.(updated);
        onClose();
      }
    } catch (err: unknown) {
      toast.error((err as Error)?.message || 'Không thể lưu bộ truyện');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEditing ? 'Chỉnh sửa Bộ Truyện & Thứ tự tập' : 'Gom Video thành Bộ Truyện mới'}
      size="lg"
      className="max-w-5xl"
    >
      {isEditing && isLoadingDetail ? (
        <div className="py-12 flex items-center justify-center gap-2 text-sm font-bold text-[var(--ink-muted)]">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>Đang tải thông tin bộ truyện...</span>
        </div>
      ) : (
        <form onSubmit={handleSave} className="flex flex-col gap-4">
          {/* Metadata Row */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 rounded-xl border-2 border-[var(--border-ink)] bg-[var(--surface-muted)]">
            <div className="md:col-span-2 flex flex-col gap-1">
              <label className="text-[11px] font-black uppercase text-[var(--ink-primary)]">
                Tên bộ truyện <span className="text-[#E63946]">*</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="VD: Phàm Nhân Tu Tiên (Trọn Bộ)"
                className="input-comic text-sm"
                required
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-black uppercase text-[var(--ink-primary)]">
                Thể loại
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(Number(e.target.value))}
                className="input-comic text-sm"
              >
                <option value={0}>-- Tự động / Chung --</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-black uppercase text-[var(--ink-primary)]">
                Tác giả / Kênh
              </label>
              <input
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="Tên tác giả hoặc kênh YouTube"
                className="input-comic text-sm"
              />
            </div>

            <div className="md:col-span-2 flex flex-col gap-1">
              <label className="text-[11px] font-black uppercase text-[var(--ink-primary)]">
                Ảnh bìa (URL, để trống sẽ lấy từ Tập 1)
              </label>
              <input
                type="url"
                value={thumbnailUrl}
                onChange={(e) => setThumbnailUrl(e.target.value)}
                placeholder="https://img.youtube.com/vi/..."
                className="input-comic text-sm font-mono"
              />
            </div>

            <div className="md:col-span-3 flex flex-col gap-1">
              <label className="text-[11px] font-black uppercase text-[var(--ink-primary)]">
                Mô tả ngắn
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Giới thiệu nội dung bộ truyện..."
                className="input-comic text-sm resize-none"
              />
            </div>

            {isAdmin && (
              <label className="md:col-span-3 flex items-center gap-2 text-xs font-extrabold text-[var(--ink-primary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isVipOnly}
                  onChange={(e) => setIsVipOnly(e.target.checked)}
                  className="w-4 h-4 accent-[#8338EC]"
                />
                <Crown className="w-4 h-4 text-[#8338EC]" />
                <span>Đánh dấu Bộ Truyện VIP (áp dụng khóa VIP cho các tập sau tập miễn phí)</span>
              </label>
            )}
          </div>

          {/* 2-Column Picker & Sorter */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Unassigned Videos */}
            <div className="lg:col-span-5 flex flex-col gap-2 border-2 border-[var(--border-ink)] rounded-xl p-3 bg-[var(--surface-card)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-comic font-extrabold text-xs uppercase text-[var(--ink-primary)]">
                  Video chưa gom bộ ({availableAudios.length})
                </h3>
                {!isAdmin && (
                  <span className="text-[10px] font-bold text-[var(--ink-muted)]">
                    Chỉ video bạn đã nhập
                  </span>
                )}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm video đã import..."
                  className="input-comic pl-8 py-1.5 text-xs"
                />
              </div>

              <div className="max-h-72 overflow-y-auto flex flex-col gap-1.5 pr-1">
                {isLoadingUnassigned ? (
                  <div className="py-8 flex items-center justify-center text-xs text-[var(--ink-muted)] gap-1.5">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang tải danh sách video...</span>
                  </div>
                ) : availableAudios.length === 0 ? (
                  <div className="py-8 text-center text-xs font-semibold text-[var(--ink-muted)]">
                    Không còn video lẻ nào chưa gom bộ.
                  </div>
                ) : (
                  availableAudios.map((audio) => (
                    <div
                      key={audio.id}
                      className="flex items-center gap-2 p-2 rounded-lg border border-[var(--border-ink)]/30 bg-[var(--surface-elevated)] hover:border-[var(--border-ink)] transition-colors"
                    >
                      <img
                        src={audio.thumbnailUrl || '/wavelink-icon.png'}
                        alt={audio.title}
                        className="w-10 h-10 rounded object-cover shrink-0 border border-[var(--border-ink)]/40"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-extrabold text-[var(--ink-primary)] line-clamp-1">
                          {audio.title}
                        </p>
                        <p className="text-[10px] font-semibold text-[var(--ink-muted)] truncate">
                          {audio.author || 'YouTube'} · {formatDuration(audio.totalDurationSeconds)}
                          {audio.totalEpisodes > 1 ? ` · ${audio.totalEpisodes} đoạn` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAddAudio(audio)}
                        className="btn-comic btn-comic-yellow px-2 py-1 text-[10px] shrink-0"
                        title="Thêm vào bộ truyện"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Right: Ordered Parts */}
            <div className="lg:col-span-7 flex flex-col gap-2 border-2 border-[var(--border-ink)] rounded-xl p-3 bg-[var(--surface-card)]">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-[#8338EC]" />
                  <h3 className="font-comic font-extrabold text-xs uppercase text-[var(--ink-primary)]">
                    Thứ tự tập trong bộ ({draftItems.length})
                  </h3>
                </div>
                {draftItems.length >= 2 && (
                  <button
                    type="button"
                    onClick={handleAutoSortByTitle}
                    className="btn-comic btn-comic-white px-2.5 py-1 text-[10px] flex items-center gap-1"
                  >
                    <ArrowUpDown className="w-3 h-3" />
                    <span>Tự sắp xếp theo số tập</span>
                  </button>
                )}
              </div>

              <div className="max-h-80 overflow-y-auto flex flex-col gap-2 pr-1">
                {draftItems.length === 0 ? (
                  <div className="py-10 text-center text-xs font-semibold text-[var(--ink-muted)] border-2 border-dashed border-[var(--border-ink)]/30 rounded-lg">
                    Chọn các video ở danh sách bên trái để thêm vào bộ truyện và sắp xếp thứ tự.
                  </div>
                ) : (
                  draftItems.map((item, idx) => (
                    <div
                      key={item.audioId}
                      draggable
                      onDragStart={() => setDragIdx(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (dragIdx !== null && dragIdx !== idx) {
                          moveItem(dragIdx, idx);
                        }
                        setDragIdx(null);
                      }}
                      className={`flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded-lg border-2 border-[var(--border-ink)] bg-[var(--surface-elevated)] ${
                        dragIdx === idx ? 'opacity-60' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <GripVertical className="w-4 h-4 text-[var(--ink-muted)] cursor-grab shrink-0 hidden sm:block" />
                        <input
                          type="number"
                          min={1}
                          max={draftItems.length}
                          defaultValue={idx + 1}
                          key={`${item.audioId}-${idx}`}
                          onBlur={(e) => {
                            const val = parseInt(e.target.value, 10);
                            if (Number.isFinite(val) && val >= 1 && val <= draftItems.length) {
                              moveItem(idx, val - 1);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const val = parseInt((e.target as HTMLInputElement).value, 10);
                              if (Number.isFinite(val) && val >= 1 && val <= draftItems.length) {
                                moveItem(idx, val - 1);
                              }
                            }
                          }}
                          aria-label={`Thứ tự của ${item.audio.title}`}
                          className="w-11 px-1.5 py-1 text-center font-mono text-xs font-black rounded border border-[var(--border-ink)] bg-[#FFE600] text-[#111113] shrink-0"
                          title="Nhập số thứ tự để đổi vị trí nhanh"
                        />
                        <div className="flex-1 min-w-0 flex flex-col gap-1">
                          <p className="text-xs font-extrabold text-[var(--ink-primary)] line-clamp-1">
                            {item.audio.title}
                          </p>
                          <input
                            type="text"
                            value={item.customTitle}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraftItems((prev) =>
                                prev.map((d, i) => (i === idx ? { ...d, customTitle: val } : d))
                              );
                            }}
                            placeholder={`Tên hiển thị (VD: Tập ${idx + 1})`}
                            className="input-comic py-1 px-2 text-[11px]"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-1 justify-end shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveItem(idx, idx - 1)}
                          className="btn-comic btn-comic-white p-1.5 disabled:opacity-35"
                          title="Đẩy lên"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === draftItems.length - 1}
                          onClick={() => moveItem(idx, idx + 1)}
                          className="btn-comic btn-comic-white p-1.5 disabled:opacity-35"
                          title="Đẩy xuống"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveAudio(item.audioId)}
                          className="btn-comic bg-[#E63946] text-white p-1.5"
                          title="Gỡ khỏi bộ"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-ink)]/20">
            <button type="button" onClick={onClose} className="btn-comic btn-comic-white px-4 py-2 text-xs">
              Hủy
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="btn-comic btn-comic-yellow px-5 py-2 text-xs flex items-center gap-1.5"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              <span>{isEditing ? 'Lưu thay đổi' : 'Tạo Bộ Truyện'}</span>
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};
