import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePlayerStore } from '@/stores/playerStore';
import { SeriesPlayerPage } from '@/views/SeriesPlayerPage';
import { HomePage } from '@/views/HomePage';
import { LibraryPage } from '@/views/LibraryPage';
import { AudioItem, Series } from '@/types';

const mockSeries: Series = {
  id: 101,
  title: 'Phàm Nhân Tu Tiên (Trọn Bộ)',
  author: 'Audio Truyện Hay',
  categoryId: 1,
  categoryName: 'Tiên Hiệp',
  totalParts: 2,
  totalEpisodes: 3,
  totalDurationSeconds: 19800,
  currentAudioId: 11,
  items: [
    {
      id: 1,
      seriesId: 101,
      audioId: 11,
      sortOrder: 1,
      customTitle: 'Tập 1: Khởi đầu',
      audio: {
        id: 11,
        youtubeVideoId: 'vidPart1_111',
        youtubeUrl: 'https://youtube.com/watch?v=vidPart1_111',
        title: 'PNTT Tập 1',
        author: 'Audio Truyện Hay',
        categoryId: 1,
        thumbnailUrl: 'https://img.youtube.com/vi/vidPart1_111/hqdefault.jpg',
        totalDurationSeconds: 1800,
        totalEpisodes: 1,
        seriesId: 101,
        seriesOrder: 1,
        episodes: [
          {
            id: 1001,
            audioId: 11,
            episodeNumber: 1,
            title: 'Tập 1 (00:00 - 30:00)',
            startSeconds: 0,
            endSeconds: 1800,
            duration: 1800,
          },
        ],
      },
    },
    {
      id: 2,
      seriesId: 101,
      audioId: 12,
      sortOrder: 2,
      customTitle: 'Phần 2: Nhập môn (Dài 5h)',
      audio: {
        id: 12,
        youtubeVideoId: 'vidPart2_222',
        youtubeUrl: 'https://youtube.com/watch?v=vidPart2_222',
        title: 'PNTT Phần 2 Full 5h',
        author: 'Audio Truyện Hay',
        categoryId: 1,
        thumbnailUrl: 'https://img.youtube.com/vi/vidPart2_222/hqdefault.jpg',
        totalDurationSeconds: 18000,
        totalEpisodes: 2,
        seriesId: 101,
        seriesOrder: 2,
        episodes: [
          {
            id: 1002,
            audioId: 12,
            episodeNumber: 1,
            title: 'Đoạn 1 (00:00:00 - 04:00:00)',
            startSeconds: 0,
            endSeconds: 14400,
            duration: 14400,
          },
          {
            id: 1003,
            audioId: 12,
            episodeNumber: 2,
            title: 'Đoạn 2 (04:00:00 - 05:00:00)',
            startSeconds: 14400,
            endSeconds: 18000,
            duration: 3600,
          },
        ],
      },
    },
  ],
};

const mockFetchMoreSeries = vi.fn();

vi.mock('@/hooks/useSeries', () => ({
  useSeriesDetail: () => ({
    data: mockSeries,
    isLoading: false,
    isError: false,
  }),
  useSeriesList: () => ({ data: { items: [] }, isLoading: false }),
  useInfiniteSeriesList: () => ({
    data: {
      pages: [
        {
          items: Array.from({ length: 10 }, (_, i) => ({
            ...mockSeries,
            id: 100 + i,
            title: `Bộ Truyện Số ${i + 1}`,
          })),
          pagination: { page: 1, limit: 10, total: 15, totalPages: 2 },
        },
      ],
    },
    hasNextPage: true,
    isFetchingNextPage: false,
    fetchNextPage: mockFetchMoreSeries,
  }),
  useUnassignedAudios: () => ({ data: [], isLoading: false }),
  useSeriesMutations: () => ({
    createSeries: { mutateAsync: vi.fn() },
    updateSeries: { mutateAsync: vi.fn() },
    deleteSeries: { mutateAsync: vi.fn() },
    addItems: { mutateAsync: vi.fn() },
    removeItem: { mutateAsync: vi.fn() },
    reorderItems: { mutateAsync: vi.fn() },
  }),
}));

describe('Series Feature (PlayerStore Queue & Adaptive Episode List)', () => {
  beforeEach(() => {
    usePlayerStore.getState().reset();
  });

  it('plays series and advances across different YouTube videos on nextEpisode/prevEpisode', () => {
    const store = usePlayerStore.getState();
    store.playSeries(mockSeries);

    let state = usePlayerStore.getState();
    expect(state.currentSeries?.id).toBe(101);
    expect(state.seriesQueue).toHaveLength(2);
    expect(state.currentAudio?.id).toBe(11);
    expect(state.currentEpisode?.id).toBe(1001);

    // Part 1 only has 1 episode -> nextEpisode must advance to Part 2 (audio 12, ep 1002)
    store.nextEpisode();
    state = usePlayerStore.getState();
    expect(state.currentAudio?.id).toBe(12);
    expect(state.currentEpisode?.id).toBe(1002);

    // Part 2 has 2 episodes -> nextEpisode advances within Part 2 to ep 1003
    store.nextEpisode();
    state = usePlayerStore.getState();
    expect(state.currentAudio?.id).toBe(12);
    expect(state.currentEpisode?.id).toBe(1003);

    // prevEpisode goes back to ep 1002, then back to Part 1 (audio 11, ep 1001)
    store.prevEpisode();
    expect(usePlayerStore.getState().currentEpisode?.id).toBe(1002);
    store.prevEpisode();
    expect(usePlayerStore.getState().currentAudio?.id).toBe(11);
    expect(usePlayerStore.getState().currentEpisode?.id).toBe(1001);

    // Playing an unrelated standalone audio clears currentSeries
    const standalone: AudioItem = {
      id: 999,
      youtubeVideoId: 'solo9999999',
      youtubeUrl: 'https://youtube.com/watch?v=solo9999999',
      title: 'Solo Video',
      author: 'Solo',
      categoryId: 1,
      thumbnailUrl: '',
      totalDurationSeconds: 600,
      totalEpisodes: 1,
      episodes: [{ id: 9991, episodeNumber: 1, title: 'Tập 1', startSeconds: 0, endSeconds: 600 }],
    };
    store.play(standalone);
    expect(usePlayerStore.getState().currentSeries).toBeNull();
    expect(usePlayerStore.getState().seriesQueue).toHaveLength(0);
  });

  it('renders Adaptive Episode List (Case 1 flat row & Case 2 collapsible group) on SeriesPlayerPage', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/series/101']}>
          <Routes>
            <Route path="/series/:id" element={<SeriesPlayerPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByText('Phàm Nhân Tu Tiên (Trọn Bộ)')).toBeInTheDocument();
    // Case 1: flat row for single-episode video
    expect(screen.getByText('Tập 1: Khởi đầu')).toBeInTheDocument();
    // Case 2: collapsible group header for multi-episode video
    expect(screen.getByText('Phần 2: Nhập môn (Dài 5h)')).toBeInTheDocument();
    expect(screen.getByText(/2 đoạn/)).toBeInTheDocument();
  });

  it('renders Series across HomePage Hero, Main Grid, and Marathon when catalog contains only Series', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seriesOnlySummary: Series = {
      ...mockSeries,
      viewCount: 42,
      formattedDuration: '05:30:00',
    };

    const { api } = await import('@/services/api');
    vi.spyOn(api.audio, 'getHomeSummary').mockResolvedValue({
      topPopular: [],
      marathonPicks: [],
      seriesCandidates: [],
      seriesList: [seriesOnlySummary],
      topAuthors: [],
    });
    vi.spyOn(api.audio, 'getAudios').mockResolvedValue([]);

    qc.setQueryData(['audios', 'home-summary'], {
      topPopular: [],
      marathonPicks: [],
      seriesCandidates: [],
      seriesList: [seriesOnlySummary],
      topAuthors: [],
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/home']}>
          <Routes>
            <Route
              path="/home"
              element={
                <HomePage
                  initialAudios={[]}
                  initialCatalogAudios={[]}
                  initialCategories={[{ id: 1, name: 'Tiên Hiệp', slug: 'tien-hiep' }]}
                  initialStats={{
                    totalAudios: 2,
                    totalEpisodes: 3,
                    listeningCount: 1,
                    completedCount: 0,
                    totalHoursListened: 5,
                  }}
                />
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const popularTab = await screen.findByRole('button', { name: /Phổ Biến/i });
    fireEvent.click(popularTab);

    expect(screen.queryByText('Chưa có truyện trong thư viện')).not.toBeInTheDocument();
    expect(screen.getByTestId('hero-carousel-track')).toHaveTextContent('Phàm Nhân Tu Tiên (Trọn Bộ)');
    expect(screen.getByTestId('home-audios-scroller')).toHaveTextContent('Phàm Nhân Tu Tiên (Trọn Bộ)');
    expect(screen.getByTestId('marathon-horizontal-scroller')).toHaveTextContent('Phàm Nhân Tu Tiên (Trọn Bộ)');
  });

  it('audioService.getHomeSummary preserves seriesList returned by backend', async () => {
    const { axiosClient } = await import('@/lib/axiosClient');
    const { audioService } = await import('@/services/audioService');
    const spy = vi.spyOn(axiosClient, 'get').mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          topPopular: [],
          marathonPicks: [],
          seriesCandidates: [],
          seriesList: [mockSeries],
          topAuthors: [],
        },
      },
    } as never);

    const summary = await audioService.getHomeSummary(true);
    expect(summary.seriesList).toHaveLength(1);
    expect(summary.seriesList?.[0].id).toBe(101);
    spy.mockRestore();
  });

  it('LibraryPage separates Bộ Truyện and Truyện Audio sections and loads next series batch on horizontal scroll', async () => {
    mockFetchMoreSeries.mockClear();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { api } = await import('@/services/api');
    vi.spyOn(api.audio, 'getAudios').mockResolvedValue([
      {
        id: 201,
        youtubeVideoId: 'libVid201',
        youtubeUrl: 'https://youtube.com/watch?v=libVid201',
        title: 'Truyện Lẻ 201',
        author: 'Tác Giả Lẻ',
        categoryId: 1,
        thumbnailUrl: '',
        totalDurationSeconds: 1200,
        totalEpisodes: 1,
      },
    ]);

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/library']}>
          <Routes>
            <Route path="/library" element={<LibraryPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByRole('region', { name: 'Khu vực Bộ Truyện' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Khu vực Truyện Audio' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Bộ Truyện/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Truyện Audio & Video/i })).toBeInTheDocument();

    const scroller = screen.getByTestId('library-series-scroller');
    Object.defineProperty(scroller, 'scrollWidth', { value: 1200, configurable: true });
    Object.defineProperty(scroller, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(scroller, 'scrollLeft', { value: 750, configurable: true });
    fireEvent.scroll(scroller);

    expect(mockFetchMoreSeries).toHaveBeenCalledTimes(1);
  });
});
