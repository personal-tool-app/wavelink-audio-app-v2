import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AudioEngineHost } from '@/components/layout/AudioEngineHost';
import { HtmlAudioEngine } from '@/lib/audio/HtmlAudioEngine';
import {
  getEffectiveStreamQuality,
  getStreamQuality,
  hasHighQualityAccess,
  isVideoStreamFailed,
  markVideoStreamFailed,
  setStreamQuality,
  STREAM_QUALITY_STORAGE_KEY,
} from '@/lib/streamConfig';
import { readCachedStreamUrl, saveCachedStreamUrl } from '@/lib/progressSnapshot';
import { usePlayerStore } from '@/stores/playerStore';
import { useAuthStore } from '@/stores/authStore';
import { audioService } from '@/services/audioService';
import { SettingsPage } from '@/views/SettingsPage';
import { PlayerPage } from '@/views/PlayerPage';
import { AudioItem } from '@/types';

const sampleTrack: AudioItem = {
  id: 801,
  youtubeVideoId: 'saverVid801',
  youtubeUrl: 'https://youtube.com/watch?v=saverVid801',
  title: 'Truyện Tiết Kiệm 4G',
  author: 'Tác Giả',
  categoryId: 1,
  thumbnailUrl: 'https://i.ytimg.com/vi/saverVid801/hqdefault.jpg',
  totalDurationSeconds: 7200,
  totalEpisodes: 1,
  episodes: [
    {
      id: 8011,
      episodeNumber: 1,
      title: 'Tập 1',
      startSeconds: 0,
      endSeconds: 7200,
      duration: 7200,
    },
  ],
};

describe('Data Saver & Bandwidth Optimization', () => {
  const origUA = navigator.userAgent;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    usePlayerStore.getState().reset();
    useAuthStore.setState({
      isLive: false,
      isInitialized: true,
      isLoading: false,
      user: { id: 1, username: 'tester', email: 't@example.com', role: 'USER', isGuest: false },
    });
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', { value: origUA, configurable: true });
    usePlayerStore.getState().setAudioElement(null);
    usePlayerStore.getState().reset();
    vi.useRealTimers();
  });

  it('defaults to saver stream quality and invalidates cached URLs when toggling quality', () => {
    expect(getStreamQuality()).toBe('saver');

    saveCachedStreamUrl('saverVid801', 'https://stream.example.com/stream/saverVid801?st=saver_tok', Date.now() + 3600_000);
    expect(readCachedStreamUrl('saverVid801')?.streamUrl).toContain('saver_tok');

    setStreamQuality('standard');
    expect(localStorage.getItem(STREAM_QUALITY_STORAGE_KEY)).toBe('standard');
    expect(getStreamQuality()).toBe('standard');
    expect(readCachedStreamUrl('saverVid801')).toBeNull();
  });

  it('passes quality and iOS preferM4a hint to stream token fetcher and avoids seeking when autoplay is false', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      configurable: true,
    });

    const tokenFetcher = vi.fn().mockResolvedValue({
      streamToken: 'tok_ios_saver',
      videoId: 'saverVid801',
      streamPath: '/stream/saverVid801?st=tok_ios_saver',
      streamUrl: 'https://stream.example.com/stream/saverVid801?st=tok_ios_saver',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      quality: 'saver' as const,
    });

    const engine = new HtmlAudioEngine(tokenFetcher);
    const el = document.createElement('audio');
    el.load = vi.fn();
    el.play = vi.fn().mockResolvedValue(undefined);
    el.pause = vi.fn();
    let currentTimeVal = 0;
    Object.defineProperty(el, 'currentTime', {
      configurable: true,
      get: () => currentTimeVal,
      set: (v: number) => {
        currentTimeVal = v;
      },
    });
    engine.attachElement(el);

    await engine.load({
      audioId: 801,
      videoId: 'saverVid801',
      episodeId: 8011,
      startSeconds: 1800,
      autoplay: false,
      playbackRate: 1.0,
    });

    expect(tokenFetcher).toHaveBeenCalledWith(801, 8011, undefined, 'saver', true);

    el.dispatchEvent(new Event('loadedmetadata'));
    // Must not seek immediately while paused (prevents extra Range chunk fetches before Play)
    expect(currentTimeVal).toBe(0);
    engine.destroy();
  });

  it('does not mount YouTubeEngineHost when activeEngine is stream', () => {
    usePlayerStore.setState({
      currentAudio: sampleTrack,
      currentEpisode: sampleTrack.episodes![0],
      activeEngine: 'stream',
      isPlaying: true,
      playbackStatus: 'playing',
    });

    render(<AudioEngineHost />);
    expect(document.getElementById('wavelink-html-audio')).toBeInTheDocument();
    expect(document.getElementById('yt-iframe-script')).toBeNull();
  });

  it('never starts parallel YouTube video fallback on mobile when stream extraction is slow', async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36',
      configurable: true,
    });

    const audioEl = document.createElement('audio');
    audioEl.load = vi.fn();
    audioEl.play = vi.fn().mockResolvedValue(undefined);
    audioEl.pause = vi.fn();

    const fakeYtPlayer = {
      loadVideoById: vi.fn(),
      playVideo: vi.fn(),
      pauseVideo: vi.fn(),
      seekTo: vi.fn(),
      setPlaybackQuality: vi.fn(),
      getCurrentTime: vi.fn().mockReturnValue(0),
      getPlaybackRate: vi.fn().mockReturnValue(1),
      getPlayerState: vi.fn().mockReturnValue(-1),
      getVideoData: vi.fn().mockReturnValue({ video_id: '' }),
    };

    vi.spyOn(audioService, 'getStreamToken').mockImplementation(
      () => new Promise(() => {}) // pending extraction
    );

    usePlayerStore.getState().setAudioElement(audioEl);
    usePlayerStore.getState().setYtInstance(fakeYtPlayer);

    usePlayerStore.getState().play(sampleTrack, sampleTrack.episodes![0], 0);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(usePlayerStore.getState().activeEngine).toBe('stream');
    expect(fakeYtPlayer.loadVideoById).not.toHaveBeenCalled();
  });

  it('allows toggling Data Saver vs Standard stream quality in SettingsPage', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const saverBtn = screen.getByTestId('stream-quality-saver-btn');
    const stdBtn = screen.getByTestId('stream-quality-standard-btn');
    expect(saverBtn).toBeInTheDocument();
    expect(stdBtn).toBeInTheDocument();

    fireEvent.click(stdBtn);
    expect(getStreamQuality()).toBe('standard');

    fireEvent.click(saverBtn);
    expect(getStreamQuality()).toBe('saver');
  });

  it('recovers out of YouTube fallback into Direct Stream when clicking Data Saver in SettingsPage', async () => {
    const audioEl = document.createElement('audio');
    audioEl.load = vi.fn();
    audioEl.play = vi.fn().mockResolvedValue(undefined);
    audioEl.pause = vi.fn();

    const tokenSpy = vi.spyOn(audioService, 'getStreamToken').mockResolvedValue({
      streamToken: 'tok_recover_saver',
      videoId: 'saverVid801',
      streamPath: '/stream/saverVid801?st=tok_recover_saver',
      streamUrl: 'https://stream.example.com/stream/saverVid801?st=tok_recover_saver',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      quality: 'saver',
    });

    markVideoStreamFailed('saverVid801');
    usePlayerStore.getState().setAudioElement(audioEl);
    usePlayerStore.setState({
      currentAudio: sampleTrack,
      currentEpisode: sampleTrack.episodes![0],
      activeEngine: 'youtube',
      isPlaying: true,
      isExplicitlyPaused: false,
      playbackStatus: 'playing',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(screen.getByTestId('stream-quality-saver-btn'));

    expect(isVideoStreamFailed('saverVid801')).toBe(false);
    expect(usePlayerStore.getState().activeEngine).toBe('stream');
    expect(tokenSpy).toHaveBeenCalledWith(801, 8011, 1, 'saver', false);
  });

  it('shows active engine/quality badge on PlayerPage and allows recovering from YouTube fallback', () => {
    const audioEl = document.createElement('audio');
    audioEl.load = vi.fn();
    audioEl.play = vi.fn().mockResolvedValue(undefined);
    audioEl.pause = vi.fn();
    vi.spyOn(audioService, 'getStreamToken').mockResolvedValue({
      streamToken: 'tok_player_badge',
      videoId: 'saverVid801',
      streamPath: '/stream/saverVid801?st=tok_player_badge',
      streamUrl: 'https://stream.example.com/stream/saverVid801?st=tok_player_badge',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      quality: 'saver',
    });

    usePlayerStore.getState().setAudioElement(audioEl);
    usePlayerStore.setState({
      currentAudio: sampleTrack,
      currentEpisode: sampleTrack.episodes![0],
      activeEngine: 'stream',
      isPlaying: true,
      isExplicitlyPaused: false,
      playbackStatus: 'playing',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/player/801']}>
          <Routes>
            <Route path="/player/:id" element={<PlayerPage initialAudio={sampleTrack} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByTestId('player-engine-status-badge')).toHaveTextContent(/Direct Audio · Tiết kiệm 4G/i);

    act(() => {
      usePlayerStore.setState({ activeEngine: 'youtube' });
    });
    expect(screen.getByTestId('player-engine-status-badge')).toHaveTextContent(/Dự phòng YouTube/i);

    const recoverBtn = screen.getByTestId('player-recover-stream-btn');
    fireEvent.click(recoverBtn);
    expect(usePlayerStore.getState().activeEngine).toBe('stream');
  });

  it('grants high quality access only to active VIP members within expiry and admins', () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 3600_000).toISOString();

    expect(hasHighQualityAccess(null)).toBe(false);
    expect(hasHighQualityAccess({ role: 'USER', isGuest: true })).toBe(false);
    expect(hasHighQualityAccess({ role: 'VIP', isGuest: true, vipExpiresAt: futureIso })).toBe(false);
    expect(hasHighQualityAccess({ role: 'USER' })).toBe(false);
    expect(hasHighQualityAccess({ role: 'VIP', membership: 'VIP', vipExpiresAt: pastIso })).toBe(false);
    expect(
      hasHighQualityAccess(
        { role: 'USER' },
        { role: 'VIP', isVip: true, vipExpiresAt: pastIso }
      )
    ).toBe(false);

    expect(hasHighQualityAccess({ role: 'VIP', vipExpiresAt: futureIso })).toBe(true);
    expect(
      hasHighQualityAccess(
        { role: 'USER' },
        { role: 'VIP', isVip: true, vipExpiresAt: futureIso }
      )
    ).toBe(true);
    expect(hasHighQualityAccess({ role: 'ADMIN' })).toBe(true);

    setStreamQuality('high');
    expect(getEffectiveStreamQuality(false)).toBe('standard');
    expect(getEffectiveStreamQuality(true)).toBe('high');
  });

  it('locks high quality tier in SettingsPage for expired/free users and unlocks for active VIP', () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 3600_000).toISOString();

    // Expired VIP with stale 'high' in storage should auto-downgrade to 'standard'
    setStreamQuality('high');
    useAuthStore.setState({
      isLive: false,
      isInitialized: true,
      isLoading: false,
      user: { id: 10, username: 'expiredvip', email: 'exp@e.com', role: 'VIP', membership: 'VIP', vipExpiresAt: pastIso },
    });

    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc1}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(getStreamQuality()).toBe('standard');
    expect(screen.getByTestId('stream-quality-high-upgrade-btn')).toBeInTheDocument();
    const highBtnLocked = screen.getByTestId('stream-quality-high-btn');
    expect(highBtnLocked).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(highBtnLocked);
    expect(getStreamQuality()).toBe('standard');
    unmount();

    // Active VIP can select 'high' freely without upgrade prompt
    useAuthStore.setState({
      isLive: false,
      isInitialized: true,
      isLoading: false,
      user: { id: 11, username: 'activevip', email: 'vip@e.com', role: 'VIP', membership: 'VIP', vipExpiresAt: futureIso },
    });

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc2}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.queryByTestId('stream-quality-high-upgrade-btn')).not.toBeInTheDocument();
    const highBtnUnlocked = screen.getByTestId('stream-quality-high-btn');
    expect(highBtnUnlocked).not.toHaveAttribute('aria-disabled');
    fireEvent.click(highBtnUnlocked);
    expect(getStreamQuality()).toBe('high');
    expect(screen.getByTestId('stream-quality-active-badge')).toHaveTextContent(/CAO NHẤT VIP/i);
  });

  it('syncs server quality downgrade from high to standard in HtmlAudioEngine and reflects effective tier on PlayerPage', async () => {
    setStreamQuality('high');
    const tokenFetcher = vi.fn().mockResolvedValue({
      streamToken: 'tok_downgraded_std',
      videoId: 'saverVid801',
      streamPath: '/stream/saverVid801?st=tok_downgraded_std',
      streamUrl: 'https://stream.example.com/stream/saverVid801?st=tok_downgraded_std',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      quality: 'standard' as const,
    });

    const audioEl = document.createElement('audio');
    audioEl.load = vi.fn();
    audioEl.play = vi.fn().mockResolvedValue(undefined);
    audioEl.pause = vi.fn();

    const engine = new HtmlAudioEngine(tokenFetcher);
    engine.attachElement(audioEl);
    await engine.load({
      audioId: 801,
      videoId: 'saverVid801',
      episodeId: 8011,
      episodeNumber: 1,
      startSeconds: 0,
      autoplay: false,
      playbackRate: 1.0,
    });

    expect(tokenFetcher).toHaveBeenCalledWith(801, 8011, 1, 'high', false);
    expect(getStreamQuality()).toBe('standard');
    expect(readCachedStreamUrl('saverVid801')?.quality).toBe('standard');

    // Stale 'high' on free user must show Tiêu chuẩn badge on PlayerPage, while active VIP shows Cao Nhất (VIP)
    setStreamQuality('high');
    usePlayerStore.setState({
      currentAudio: sampleTrack,
      currentEpisode: sampleTrack.episodes![0],
      activeEngine: 'stream',
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/player/801']}>
          <Routes>
            <Route path="/player/:id" element={<PlayerPage initialAudio={sampleTrack} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByTestId('player-engine-status-badge')).toHaveTextContent(/Tiêu chuẩn/i);
    unmount();

    useAuthStore.setState({
      user: {
        id: 21,
        username: 'vip',
        email: 'vip@e.com',
        role: 'VIP',
        vipExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const qcVip = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qcVip}>
        <MemoryRouter initialEntries={['/player/801']}>
          <Routes>
            <Route path="/player/:id" element={<PlayerPage initialAudio={sampleTrack} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByTestId('player-engine-status-badge')).toHaveTextContent(/Cao nhất \(VIP/i);
  });
});
