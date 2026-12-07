import React from 'react';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePlayerStore, htmlAudioEngine } from '@/stores/playerStore';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/services/api';
import { PlayerPage } from '@/views/PlayerPage';
import { SettingsPage } from '@/views/SettingsPage';
import {
  detectMediaSource,
  extractTikTokId,
  getAudioSourceType,
  isTikTokUrl,
} from '@/lib/utils';
import type { AudioItem, Series } from '@/types';

const multiEpAudio: AudioItem = {
  id: 501,
  sourceType: 'youtube',
  youtubeVideoId: 'autoVid0001',
  youtubeUrl: 'https://www.youtube.com/watch?v=autoVid0001',
  title: 'Truyện Nhiều Tập',
  author: 'Kênh Audio',
  categoryId: 1,
  categoryName: 'Tiên Hiệp',
  thumbnailUrl: 'https://img.youtube.com/vi/autoVid0001/hqdefault.jpg',
  totalDurationSeconds: 7200,
  formattedDuration: '2h 00m',
  totalEpisodes: 2,
  episodes: [
    {
      id: 5011,
      audioId: 501,
      episodeNumber: 1,
      title: 'Tập 1',
      startSeconds: 0,
      endSeconds: 3600,
      duration: 3600,
    },
    {
      id: 5012,
      audioId: 501,
      episodeNumber: 2,
      title: 'Tập 2',
      startSeconds: 3600,
      endSeconds: 7200,
      duration: 3600,
    },
  ],
};

const seriesPart2Audio: AudioItem = {
  id: 502,
  sourceType: 'youtube',
  youtubeVideoId: 'autoVid0002',
  youtubeUrl: 'https://www.youtube.com/watch?v=autoVid0002',
  title: 'Truyện Phần 2',
  author: 'Kênh Audio',
  categoryId: 1,
  categoryName: 'Tiên Hiệp',
  thumbnailUrl: 'https://img.youtube.com/vi/autoVid0002/hqdefault.jpg',
  totalDurationSeconds: 3600,
  formattedDuration: '1h 00m',
  totalEpisodes: 1,
  episodes: [
    {
      id: 5021,
      audioId: 502,
      episodeNumber: 1,
      title: 'Tập 1',
      startSeconds: 0,
      endSeconds: 3600,
      duration: 3600,
    },
  ],
};

const mockSeries: Series = {
  id: 90,
  title: 'Bộ Truyện Tự Chuyển Phần',
  slug: 'bo-truyen-tu-chuyen-phan',
  author: 'Kênh Audio',
  thumbnailUrl: 'https://img.youtube.com/vi/autoVid0001/hqdefault.jpg',
  categoryId: 1,
  categoryName: 'Tiên Hiệp',
  status: 'ACTIVE',
  isVipOnly: false,
  createdBy: 1,
  totalParts: 2,
  totalEpisodes: 3,
  totalDurationSeconds: 10800,
  items: [
    { id: 1, seriesId: 90, audioId: 501, sortOrder: 1, audio: multiEpAudio },
    { id: 2, seriesId: 90, audioId: 502, sortOrder: 2, audio: seriesPart2Audio },
  ],
};

const tiktokAudio: AudioItem = {
  id: 777,
  sourceType: 'tiktok',
  youtubeVideoId: 'tt_7345678901234567890',
  youtubeUrl: 'https://www.tiktok.com/@truyenaudio/video/7345678901234567890',
  title: 'Audio Truyện Đêm Khuya TikTok',
  author: 'truyenaudio',
  categoryId: 1,
  categoryName: 'Kinh Dị',
  thumbnailUrl: 'https://p16-sign-sg.tiktokcdn.com/thumb.jpeg',
  totalDurationSeconds: 240,
  formattedDuration: '04m 00s',
  totalEpisodes: 1,
  episodes: [
    {
      id: 7771,
      audioId: 777,
      episodeNumber: 1,
      title: 'Tập 1 (00:00 - 04:00)',
      startSeconds: 0,
      endSeconds: 240,
      duration: 240,
    },
  ],
};

describe('Auto-Play Next & Series Auto-Advance', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlayerStore.getState().reset();
    usePlayerStore.getState().setAutoPlayNext(true);
    useAuthStore.setState({
      user: {
        id: 1,
        username: 'tester',
        email: 'tester@test.local',
        role: 'USER',
        membership: 'FREE',
        isGuest: false,
      },
      isLive: false,
      isLoading: false,
      isInitialized: true,
    });
  });

  afterEach(() => {
    usePlayerStore.getState().setAudioElement(null);
    usePlayerStore.getState().reset();
    vi.restoreAllMocks();
  });

  it('persists autoPlayNext toggle in localStorage', () => {
    expect(usePlayerStore.getState().autoPlayNext).toBe(true);
    const next = usePlayerStore.getState().toggleAutoPlayNext();
    expect(next).toBe(false);
    expect(usePlayerStore.getState().autoPlayNext).toBe(false);
    expect(localStorage.getItem('wavelink_auto_play_next')).toBe('false');

    usePlayerStore.getState().setAutoPlayNext(true);
    expect(usePlayerStore.getState().autoPlayNext).toBe(true);
    expect(localStorage.getItem('wavelink_auto_play_next')).toBe('true');
  });

  it('stops playback at end of episode when autoPlayNext is disabled', () => {
    usePlayerStore.getState().setAutoPlayNext(false);
    usePlayerStore.getState().play(multiEpAudio, multiEpAudio.episodes![0], 3590);

    usePlayerStore.getState().handleEpisodeComplete();

    const state = usePlayerStore.getState();
    expect(state.currentEpisode?.id).toBe(5011);
    expect(state.isPlaying).toBe(false);
    expect(state.playbackStatus).toBe('ended');
    expect(state.isExplicitlyPaused).toBe(true);
  });

  it('auto-advances to next part in seriesQueue when finishing last episode of a series part', () => {
    usePlayerStore.getState().setAutoPlayNext(true);
    usePlayerStore.getState().playSeries(mockSeries, 501, multiEpAudio.episodes![1], 3595);

    expect(usePlayerStore.getState().currentAudio?.id).toBe(501);
    expect(usePlayerStore.getState().currentEpisode?.id).toBe(5012);

    usePlayerStore.getState().handleEpisodeComplete();

    const state = usePlayerStore.getState();
    expect(state.currentAudio?.id).toBe(502);
    expect(state.currentEpisode?.id).toBe(5021);
    expect(state.isPlaying).toBe(true);
  });

  it('resumes htmlAudioEngine.play() in stream mode when audio ended during episode advance', () => {
    vi.spyOn(htmlAudioEngine, 'isReady').mockReturnValue(true);
    vi.spyOn(htmlAudioEngine, 'getTime').mockReturnValue(3595);
    vi.spyOn(htmlAudioEngine, 'isEnded').mockReturnValue(true);
    const seekSpy = vi.spyOn(htmlAudioEngine, 'seek').mockImplementation(() => {});
    const playSpy = vi.spyOn(htmlAudioEngine, 'play').mockResolvedValue(undefined);

    usePlayerStore.setState({
      currentAudio: multiEpAudio,
      currentEpisode: multiEpAudio.episodes![0],
      activeEngine: 'stream',
      isPlaying: true,
      isExplicitlyPaused: false,
      autoPlayNext: true,
      duration: 3600,
    });

    usePlayerStore.getState().handleEpisodeComplete();

    expect(usePlayerStore.getState().currentEpisode?.id).toBe(5012);
    expect(seekSpy).toHaveBeenCalledWith(3600);
    expect(playSpy).toHaveBeenCalledWith(3600);
  });
});

describe('TikTok Source Detection, Playback Isolation & UI', () => {
  beforeEach(() => {
    localStorage.clear();
    usePlayerStore.getState().reset();
    usePlayerStore.getState().setAutoPlayNext(true);
    useAuthStore.setState({
      user: {
        id: 1,
        username: 'tester',
        email: 'tester@test.local',
        role: 'USER',
        membership: 'FREE',
        isGuest: false,
      },
      isLive: false,
      isLoading: false,
      isInitialized: true,
    });
  });

  afterEach(() => {
    usePlayerStore.getState().setAudioElement(null);
    usePlayerStore.getState().reset();
    vi.restoreAllMocks();
  });

  it('accurately detects YouTube and TikTok URLs and source types', () => {
    expect(detectMediaSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('youtube');
    expect(detectMediaSource('https://www.tiktok.com/@user/video/7345678901234567890')).toBe('tiktok');
    expect(detectMediaSource('https://vt.tiktok.com/ZSFabc123/')).toBe('tiktok');
    expect(isTikTokUrl('https://vm.tiktok.com/ZMabc123/')).toBe(true);
    expect(extractTikTokId('https://www.tiktok.com/@user/video/7345678901234567890')).toBe(
      'tt_7345678901234567890'
    );
    expect(getAudioSourceType(tiktokAudio)).toBe('tiktok');
    expect(getAudioSourceType(multiEpAudio)).toBe('youtube');
  });

  it('forces stream engine for TikTok audio and never falls back to YouTube IFrame', () => {
    vi.spyOn(htmlAudioEngine, 'isReady').mockReturnValue(true);
    vi.spyOn(htmlAudioEngine, 'load').mockResolvedValue(undefined);
    vi.spyOn(htmlAudioEngine, 'primeUserGesture').mockImplementation(() => {});

    usePlayerStore.getState().play(tiktokAudio, tiktokAudio.episodes![0], 0);
    expect(usePlayerStore.getState().activeEngine).toBe('stream');

    usePlayerStore.getState().fallbackToYouTube('TikTok stream failed');
    const afterFallback = usePlayerStore.getState();
    expect(afterFallback.activeEngine).toBe('stream');
    expect(afterFallback.playbackStatus).toBe('error');
    expect(afterFallback.isPlaying).toBe(false);
    expect(afterFallback.playbackError).toContain('TikTok stream failed');
  });

  it('renders TikTok badge (hiding YouTube sync) and Auto-Play toggle on PlayerPage', async () => {
    vi.spyOn(api.audio, 'getAudioById').mockResolvedValue(tiktokAudio);
    vi.spyOn(api.audio, 'getAudios').mockResolvedValue([tiktokAudio]);

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/player/777']}>
          <Routes>
            <Route path="/player/:id" element={<PlayerPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('player-audio-title')).toHaveTextContent('Audio Truyện Đêm Khuya TikTok');
    });

    expect(screen.getByTestId('open-tiktok-source-link')).toBeInTheDocument();
    expect(screen.queryByTestId('open-yt-sync-btn')).toBeNull();

    const toggleBtn = screen.getByTestId('player-autoplay-toggle-btn');
    expect(toggleBtn).toHaveTextContent('Tự chuyển tập: Bật');
    fireEvent.click(toggleBtn);
    expect(usePlayerStore.getState().autoPlayNext).toBe(false);
    expect(toggleBtn).toHaveTextContent('Tự chuyển tập: Tắt');
  });

  it('renders Auto-Play toggle on SettingsPage and syncs with playerStore', () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const settingsBtn = screen.getByTestId('settings-autoplay-toggle-btn');
    expect(settingsBtn).toHaveTextContent('ĐANG BẬT');
    fireEvent.click(settingsBtn);
    expect(usePlayerStore.getState().autoPlayNext).toBe(false);
    expect(settingsBtn).toHaveTextContent('ĐANG TẮT');
  });
});
