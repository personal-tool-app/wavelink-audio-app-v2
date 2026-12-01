export interface WindowRuntimeEnv {
  VITE_API_BASE_URL?: string;
  API_BASE_URL?: string;
  STREAM_BASE_URL?: string;
  VITE_STREAM_BASE_URL?: string;
  AUDIO_ENGINE?: string;
  VITE_AUDIO_ENGINE?: string;
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  APP_ENV?: string;
}

export function getWindowRuntimeEnv(): WindowRuntimeEnv | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { __ENV__?: WindowRuntimeEnv }).__ENV__;
}

export function getBuildEnvValue(keys: string[]): string {
  const metaEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      : undefined;
  if (metaEnv) {
    for (const key of keys) {
      const val = metaEnv[key];
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
  }
  if (typeof process !== 'undefined' && process.env) {
    for (const key of keys) {
      const val = process.env[key];
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
  }
  return '';
}

export function buildWebSocketUrl(apiBase: string, wsPath: string, query = ''): string {
  let protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  let host = window.location.host;

  if (apiBase.startsWith('http://') || apiBase.startsWith('https://')) {
    try {
      const parsed = new URL(apiBase);
      host = parsed.host;
      protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    } catch {
      // Fallback to current window host
    }
  } else if (
    !apiBase.startsWith('/') &&
    (apiBase.includes('8080') || host.includes('5173') || host.includes('3000'))
  ) {
    host = `${window.location.hostname}:8080`;
  }

  return `${protocol}//${host}${wsPath}${query}`;
}
