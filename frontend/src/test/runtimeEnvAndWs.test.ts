import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildWebSocketUrl } from '@/lib/runtimeEnv';

describe('runtimeEnv and API/WS resolution', () => {
  beforeEach(() => {
    vi.resetModules();
    delete (window as unknown as { __ENV__?: unknown }).__ENV__;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('builds relative same-origin WebSocket URL when API_BASE is /api/v1 even on port 5173 or 3000', () => {
    vi.stubGlobal('location', {
      protocol: 'http:',
      host: 'localhost:5173',
      hostname: 'localhost',
      port: '5173',
      origin: 'http://localhost:5173',
    });
    expect(buildWebSocketUrl('/api/v1', '/api/v1/community/ws', '?token=abc')).toBe(
      'ws://localhost:5173/api/v1/community/ws?token=abc'
    );

    vi.stubGlobal('location', {
      protocol: 'https:',
      host: 'audio.example.com',
      hostname: 'audio.example.com',
      port: '',
      origin: 'https://audio.example.com',
    });
    expect(buildWebSocketUrl('/api/v1', '/api/v1/notifications/ws', '?token=xyz')).toBe(
      'wss://audio.example.com/api/v1/notifications/ws?token=xyz'
    );
  });

  it('builds direct backend WebSocket URL when API_BASE is absolute http(s) URL', () => {
    expect(buildWebSocketUrl('http://localhost:8080/api/v1', '/api/v1/community/ws')).toBe(
      'ws://localhost:8080/api/v1/community/ws'
    );
    expect(buildWebSocketUrl('https://api.example.com/api/v1', '/api/v1/community/ws')).toBe(
      'wss://api.example.com/api/v1/community/ws'
    );
  });

  it('resolves API_BASE from window.__ENV__ first, then VITE_API_BASE_URL, then custom domain /api/v1', async () => {
    (window as unknown as { __ENV__?: { VITE_API_BASE_URL?: string } }).__ENV__ = {
      VITE_API_BASE_URL: 'https://custom-runtime.example.com/api/v1/',
    };
    const mod1 = await import('@/lib/axiosClient');
    expect(mod1.API_BASE).toBe('https://custom-runtime.example.com/api/v1');

    vi.resetModules();
    (window as unknown as { __ENV__?: { VITE_API_BASE_URL?: string } }).__ENV__ = {
      VITE_API_BASE_URL: '',
    };
    vi.stubEnv('VITE_API_BASE_URL', '/api/v1');
    const mod2 = await import('@/lib/axiosClient');
    expect(mod2.API_BASE).toBe('/api/v1');
  });

  it('reads Google Client ID from runtime env or build env without hardcoded fallback', async () => {
    const { getGoogleClientId } = await import('@/lib/googleAuth');
    expect(getGoogleClientId()).toBe('');

    (window as unknown as { __ENV__?: { VITE_GOOGLE_CLIENT_ID?: string } }).__ENV__ = {
      VITE_GOOGLE_CLIENT_ID: 'my-personal-client-id.apps.googleusercontent.com',
    };
    expect(getGoogleClientId()).toBe('my-personal-client-id.apps.googleusercontent.com');
  });
});
