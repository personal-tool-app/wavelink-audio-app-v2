import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { seriesService, SeriesFilter } from '@/services/seriesService';
import { CreateSeriesPayload, UpdateSeriesPayload } from '@/types';
import { useAuthStore } from '@/stores/authStore';

export function useSeriesList(filter: SeriesFilter = {}, enabled = true) {
  const { isLive } = useAuthStore();
  return useQuery({
    queryKey: ['series', 'list', filter],
    queryFn: () => seriesService.listSeries(filter),
    enabled: isLive && enabled,
    staleTime: 30_000,
  });
}

export function useInfiniteSeriesList(
  filter: Omit<SeriesFilter, 'page' | 'all'> = {},
  enabled = true
) {
  const { isLive } = useAuthStore();
  const limit = filter.limit || 10;
  return useInfiniteQuery({
    queryKey: ['series', 'infinite', { ...filter, limit }],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      seriesService.listSeries({ ...filter, page: pageParam, limit }),
    getNextPageParam: (lastPage) => {
      const pag = lastPage?.pagination;
      if (!pag) return undefined;
      return pag.page < pag.totalPages ? pag.page + 1 : undefined;
    },
    enabled: isLive && enabled,
    staleTime: 30_000,
  });
}

export function useSeriesDetail(id: number | string | undefined) {
  const { isLive } = useAuthStore();
  return useQuery({
    queryKey: ['series', 'detail', String(id || '')],
    queryFn: () => seriesService.getSeriesById(id!),
    enabled: Boolean(id) && isLive,
    staleTime: 15_000,
  });
}

export function useUnassignedAudios(search = '', enabled = true, createdBy?: number) {
  const { isLive, user } = useAuthStore();
  return useQuery({
    queryKey: ['series', 'unassigned', user?.id || 0, search, createdBy || 0],
    queryFn: () => seriesService.getUnassignedAudios(search, createdBy),
    enabled: Boolean(user && !user.isGuest && isLive && enabled),
    staleTime: 10_000,
  });
}

export function useSeriesMutations() {
  const queryClient = useQueryClient();

  const invalidateAll = (seriesId?: number | string) => {
    queryClient.invalidateQueries({ queryKey: ['series'] });
    queryClient.invalidateQueries({ queryKey: ['audios'] });
    queryClient.invalidateQueries({ queryKey: ['home-summary'] });
    if (seriesId) {
      queryClient.invalidateQueries({ queryKey: ['series', 'detail', String(seriesId)] });
    }
  };

  const createSeries = useMutation({
    mutationFn: (payload: CreateSeriesPayload) => seriesService.createSeries(payload),
    onSuccess: () => invalidateAll(),
  });

  const updateSeries = useMutation({
    mutationFn: ({ id, payload }: { id: number | string; payload: UpdateSeriesPayload }) =>
      seriesService.updateSeries(id, payload),
    onSuccess: (_res, vars) => invalidateAll(vars.id),
  });

  const deleteSeries = useMutation({
    mutationFn: (id: number | string) => seriesService.deleteSeries(id),
    onSuccess: () => invalidateAll(),
  });

  const addItems = useMutation({
    mutationFn: ({
      seriesId,
      items,
    }: {
      seriesId: number | string;
      items: Array<{ audioId: number; customTitle?: string }>;
    }) => seriesService.addItems(seriesId, items),
    onSuccess: (_res, vars) => invalidateAll(vars.seriesId),
  });

  const removeItem = useMutation({
    mutationFn: ({ seriesId, audioId }: { seriesId: number | string; audioId: number | string }) =>
      seriesService.removeItem(seriesId, audioId),
    onSuccess: (_res, vars) => invalidateAll(vars.seriesId),
  });

  const reorderItems = useMutation({
    mutationFn: ({
      seriesId,
      items,
    }: {
      seriesId: number | string;
      items: Array<{ audioId: number; sortOrder?: number; customTitle?: string }>;
    }) => seriesService.reorderItems(seriesId, items),
    onSuccess: (_res, vars) => invalidateAll(vars.seriesId),
  });

  return {
    createSeries,
    updateSeries,
    deleteSeries,
    addItems,
    removeItem,
    reorderItems,
  };
}
