import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ensureGoogleGsiScript,
  isGoogleOAuthReady,
  openGoogleOAuthPopup,
  requestGoogleOAuthToken,
} from '@/lib/googleAuth';

describe('googleAuth OAuth helper', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = '';
    delete (window as unknown as { google?: unknown }).google;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads GSI script dynamically and resolves true once google.accounts.oauth2 is available', async () => {
    expect(isGoogleOAuthReady()).toBe(false);
    const promise = ensureGoogleGsiScript(2000);

    const script = document.getElementById('google-gsi-client-script') as HTMLScriptElement | null;
    expect(script).not.toBeNull();
    expect(script?.src).toContain('https://accounts.google.com/gsi/client');

    (window as unknown as { google: unknown }).google = {
      accounts: {
        oauth2: {
          initTokenClient: vi.fn(),
        },
      },
    };
    script?.dispatchEvent(new Event('load'));

    await expect(promise).resolves.toBe(true);
    expect(isGoogleOAuthReady()).toBe(true);
  });

  it('invokes GSI initTokenClient and reports popup_failed_to_open via onError instead of failing silently', async () => {
    const requestAccessToken = vi.fn();
    let capturedErrorCb: ((err: { type?: string }) => void) | undefined;

    (window as unknown as { google: unknown }).google = {
      accounts: {
        oauth2: {
          initTokenClient: vi.fn((cfg) => {
            capturedErrorCb = cfg.error_callback;
            return { requestAccessToken };
          }),
        },
      },
    };

    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onCancel = vi.fn();

    await requestGoogleOAuthToken({
      clientId: 'test-client-id.apps.googleusercontent.com',
      onSuccess,
      onError,
      onCancel,
    });

    expect(requestAccessToken).toHaveBeenCalledWith({ prompt: 'select_account' });
    expect(capturedErrorCb).toBeTypeOf('function');

    capturedErrorCb?.({ type: 'popup_failed_to_open' });
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('chặn'));

    capturedErrorCb?.({ type: 'popup_closed' });
    expect(onCancel).toHaveBeenCalledWith(expect.stringContaining('đóng'));
  });

  it('falls back to OAuth popup when GSI script fails to load and reads token from popup hash', async () => {
    const mockPopup = {
      closed: false,
      close: vi.fn(),
      location: {
        href: 'https://accounts.google.com/o/oauth2/v2/auth',
        origin: 'https://accounts.google.com',
        hash: '',
      },
    };
    const openSpy = vi.fn(() => mockPopup);
    vi.stubGlobal('open', openSpy);

    const onSuccess = vi.fn();
    const onError = vi.fn();

    const promise = requestGoogleOAuthToken({
      clientId: 'test-client-id.apps.googleusercontent.com',
      allowFullPageRedirect: false,
      onSuccess,
      onError,
    });

    const script = document.getElementById('google-gsi-client-script') as HTMLScriptElement;
    script.dispatchEvent(new Event('error'));
    await promise;

    expect(openSpy).toHaveBeenCalledTimes(1);

    mockPopup.location.origin = window.location.origin;
    mockPopup.location.href = `${window.location.origin}/#access_token=abc123&id_token=id456`;
    mockPopup.location.hash = '#access_token=abc123&id_token=id456';

    vi.advanceTimersByTime(400);

    expect(mockPopup.close).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith({
      accessToken: 'abc123',
      credential: 'id456',
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports error when fallback popup is blocked and full-page redirect is disabled', () => {
    vi.stubGlobal('open', vi.fn(() => null));
    const onSuccess = vi.fn();
    const onError = vi.fn();

    openGoogleOAuthPopup({
      clientId: 'test-client-id.apps.googleusercontent.com',
      allowFullPageRedirect: false,
      onSuccess,
      onError,
    });

    expect(onError).toHaveBeenCalledWith(expect.stringContaining('Popup'));
    expect(onSuccess).not.toHaveBeenCalled();
  });
});
