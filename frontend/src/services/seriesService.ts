import { axiosClient } from '@/lib/axiosClient';
import {
  AudioItem,
  CreateSeriesPayload,
  Series,
  UpdateSeriesPayload,
} from '@/types';

export interface SeriesFilter {
  search?: string;
  categoryId?: number | null;
  my?: boolean;
  createdBy?: number;
  status?: string;
  page?: number;
  limit?: number;
  all?: boolean;
}

export interface SeriesListResponse {
  items: Series[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export const seriesService = {
  async listSeries(filter: SeriesFilter = {}): Promise<SeriesListResponse> {
    const params = new URLSearchParams();
    if (filter.search?.trim()) params.append('search', filter.search.trim());
    if (filter.categoryId) params.append('categoryId', String(filter.categoryId));
    if (filter.my) params.append('my', 'true');
    if (filter.createdBy) params.append('createdBy', String(filter.createdBy));
    if (filter.status) params.append('status', filter.status);
    if (filter.page) params.append('page', String(filter.page));
    if (filter.limit) params.append('limit', String(filter.limit));
    if (filter.all) params.append('all', 'true');

    const res = await axiosClient.get<{
      success: boolean;
      data: SeriesListResponse;
    }>(`/series?${params.toString()}`);

    if (res.data.success && res.data.data) {
      return res.data.data;
    }
    return { items: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 1 } };
  },

  async getSeriesById(id: number | string): Promise<Series | null> {
    const res = await axiosClient.get<{
      success: boolean;
      data: Series;
    }>(`/series/${id}`);
    return res.data.success ? res.data.data : null;
  },

  async getUnassignedAudios(search = '', createdBy?: number): Promise<AudioItem[]> {
    const params = new URLSearchParams();
    if (search.trim()) params.append('search', search.trim());
    if (createdBy) params.append('createdBy', String(createdBy));
    params.append('limit', '200');

    const res = await axiosClient.get<{
      success: boolean;
      data: { items: AudioItem[] };
    }>(`/series/unassigned?${params.toString()}`);
    return res.data.success && res.data.data?.items ? res.data.data.items : [];
  },

  async createSeries(payload: CreateSeriesPayload): Promise<Series> {
    const res = await axiosClient.post<{
      success: boolean;
      data: Series;
      error?: { message?: string };
    }>('/series', payload);
    if (!res.data.success || !res.data.data) {
      throw new Error(res.data.error?.message || 'Không thể tạo bộ truyện');
    }
    return res.data.data;
  },

  async updateSeries(id: number | string, payload: UpdateSeriesPayload): Promise<Series> {
    const res = await axiosClient.put<{
      success: boolean;
      data: Series;
      error?: { message?: string };
    }>(`/series/${id}`, payload);
    if (!res.data.success || !res.data.data) {
      throw new Error(res.data.error?.message || 'Không thể cập nhật bộ truyện');
    }
    return res.data.data;
  },

  async deleteSeries(id: number | string): Promise<void> {
    await axiosClient.delete(`/series/${id}`);
  },

  async addItems(
    seriesId: number | string,
    items: Array<{ audioId: number; customTitle?: string }>
  ): Promise<void> {
    await axiosClient.post(`/series/${seriesId}/items`, { items });
  },

  async removeItem(seriesId: number | string, audioId: number | string): Promise<void> {
    await axiosClient.delete(`/series/${seriesId}/items/${audioId}`);
  },

  async reorderItems(
    seriesId: number | string,
    items: Array<{ audioId: number; sortOrder?: number; customTitle?: string }>
  ): Promise<void> {
    await axiosClient.put(`/series/${seriesId}/items/reorder`, { items });
  },
};
