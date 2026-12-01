import { getBuildEnvValue, getWindowRuntimeEnv } from '@/lib/runtimeEnv';

export function getGoogleClientId(): string {
  const runtime = getWindowRuntimeEnv();
  const runtimeId = runtime?.VITE_GOOGLE_CLIENT_ID || runtime?.GOOGLE_CLIENT_ID;
  if (runtimeId && runtimeId.trim().length > 0) {
    return runtimeId.trim();
  }

  return getBuildEnvValue(['VITE_GOOGLE_CLIENT_ID', 'NEXT_PUBLIC_GOOGLE_CLIENT_ID']);
}
