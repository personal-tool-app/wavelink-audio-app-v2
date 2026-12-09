import { getBuildEnvValue, getWindowRuntimeEnv } from '@/lib/runtimeEnv';

const GOOGLE_GSI_SCRIPT_ID = 'google-gsi-client-script';
const GOOGLE_GSI_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

interface GoogleOAuthTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GoogleOAuthErrorResponse {
  type?: string;
  message?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleAccountsOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (resp: GoogleOAuthTokenResponse) => void;
    error_callback?: (err: GoogleOAuthErrorResponse) => void;
  }) => GoogleTokenClient;
}

type GoogleWindow = Window & {
  google?: {
    accounts?: {
      oauth2?: GoogleAccountsOAuth2;
    };
  };
};

export interface GoogleOAuthTokenResult {
  accessToken?: string;
  credential?: string;
}

export interface RequestGoogleOAuthOptions {
  clientId: string;
  scope?: string;
  /** Cho phép fallback redirect toàn trang khi popup bị chặn (chỉ an toàn trên AuthPage). */
  allowFullPageRedirect?: boolean;
  onSuccess: (tokens: GoogleOAuthTokenResult) => void | Promise<void>;
  onError: (message: string) => void;
  onCancel?: (message: string) => void;
}

let pendingGsiPromise: Promise<boolean> | null = null;

export function getGoogleClientId(): string {
  const runtime = getWindowRuntimeEnv();
  const runtimeId = runtime?.VITE_GOOGLE_CLIENT_ID || runtime?.GOOGLE_CLIENT_ID;
  if (runtimeId && runtimeId.trim().length > 0) {
    return runtimeId.trim();
  }

  return getBuildEnvValue(['VITE_GOOGLE_CLIENT_ID', 'NEXT_PUBLIC_GOOGLE_CLIENT_ID']);
}

export function isGoogleOAuthReady(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as GoogleWindow).google?.accounts?.oauth2);
}

/**
 * Nạp Google Identity Services script theo nhu cầu và đợi sẵn sàng (tránh fail im lặng ở SettingsPage).
 */
export function ensureGoogleGsiScript(timeoutMs = 4500): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  if (isGoogleOAuthReady()) {
    return Promise.resolve(true);
  }
  if (pendingGsiPromise) {
    return pendingGsiPromise;
  }

  const existing = document.getElementById(GOOGLE_GSI_SCRIPT_ID) as HTMLScriptElement | null;
  if (existing && (existing.dataset.gsiStatus === 'error' || existing.dataset.gsiStatus === 'timeout')) {
    existing.remove();
  }

  pendingGsiPromise = new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const existingScript = document.getElementById(GOOGLE_GSI_SCRIPT_ID) as HTMLScriptElement | null;
    const script = existingScript ?? document.createElement('script');

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (pollTimer) clearInterval(pollTimer);
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
      pendingGsiPromise = null;
    };

    const finish = (ok: boolean, status?: 'error' | 'timeout') => {
      if (settled) return;
      settled = true;
      if (status) {
        script.dataset.gsiStatus = status;
      }
      cleanup();
      resolve(ok);
    };

    const onLoad = () => {
      if (isGoogleOAuthReady()) {
        script.dataset.gsiStatus = 'ready';
        finish(true);
      } else {
        finish(false, 'error');
      }
    };

    const onError = () => {
      finish(false, 'error');
    };

    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);

    timer = setTimeout(() => {
      finish(isGoogleOAuthReady(), isGoogleOAuthReady() ? undefined : 'timeout');
    }, timeoutMs);

    // Dự phòng nếu script đã tải xong trước khi gắn listener
    pollTimer = setInterval(() => {
      if (isGoogleOAuthReady()) {
        script.dataset.gsiStatus = 'ready';
        finish(true);
      }
    }, 100);

    if (!existingScript) {
      script.id = GOOGLE_GSI_SCRIPT_ID;
      script.src = GOOGLE_GSI_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });

  return pendingGsiPromise;
}

/**
 * Fallback OAuth popup trực tiếp khi GSI script bị trình duyệt/extension (như Brave Shields) chặn.
 */
export function openGoogleOAuthPopup(options: RequestGoogleOAuthOptions): void {
  if (typeof window === 'undefined') return;
  const { clientId, allowFullPageRedirect = false, onSuccess, onError, onCancel } = options;
  const redirectUri = window.location.origin;
  const scope = options.scope || 'openid profile email';
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
    clientId
  )}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=token%20id_token&scope=${encodeURIComponent(
    scope
  )}&nonce=${Date.now()}&prompt=select_account`;

  const popup = window.open(authUrl, 'google_login_popup', 'width=520,height=650,left=200,top=100');
  if (!popup) {
    if (allowFullPageRedirect) {
      window.location.href = authUrl;
      return;
    }
    onError('Trình duyệt đã chặn cửa sổ Google (Popup). Vui lòng cho phép Popup hoặc tắt Brave Shields cho trang web này.');
    return;
  }

  let done = false;
  let checkPopup: ReturnType<typeof setInterval> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const stopPolling = () => {
    if (done) return;
    done = true;
    if (checkPopup) clearInterval(checkPopup);
    if (maxTimer) clearTimeout(maxTimer);
  };

  maxTimer = setTimeout(() => {
    stopPolling();
    if (!popup.closed) {
      try {
        popup.close();
      } catch {
        // Ignore close error
      }
    }
    onError('Quá thời gian chờ xác thực Google. Vui lòng thử lại.');
  }, 120000);

  checkPopup = setInterval(() => {
    try {
      if (popup.closed) {
        stopPolling();
        onCancel?.('Đã đóng cửa sổ xác thực Google.');
        return;
      }
      const popupHref = popup.location.href || '';
      const popupOrigin = popup.location.origin || (popupHref ? new URL(popupHref).origin : '');
      if (popupOrigin === window.location.origin && popup.location.hash) {
        const hashParams = new URLSearchParams(popup.location.hash.substring(1));
        const idToken = hashParams.get('id_token');
        const accessToken = hashParams.get('access_token');
        const oauthError = hashParams.get('error');
        const oauthErrorDesc = hashParams.get('error_description');
        stopPolling();
        popup.close();

        if (idToken || accessToken) {
          void onSuccess({
            credential: idToken || undefined,
            accessToken: accessToken || undefined,
          });
        } else if (oauthError) {
          onError(oauthErrorDesc || oauthError);
        } else {
          onError('Không nhận được mã xác thực từ Google.');
        }
      }
    } catch {
      // Cross-origin trước khi Google redirect về origin của app
    }
  }, 350);
}

function launchGsiTokenClient(options: RequestGoogleOAuthOptions): void {
  const oauth2 = (window as GoogleWindow).google?.accounts?.oauth2;
  if (!oauth2) {
    openGoogleOAuthPopup(options);
    return;
  }

  const tokenClient = oauth2.initTokenClient({
    client_id: options.clientId,
    scope: options.scope || 'email profile openid',
    callback: (resp) => {
      if (resp.access_token) {
        void options.onSuccess({ accessToken: resp.access_token });
      } else if (resp.error) {
        options.onError(resp.error_description || resp.error);
      } else {
        options.onError('Không nhận được mã xác thực từ Google.');
      }
    },
    error_callback: (err) => {
      if (err?.type === 'popup_failed_to_open') {
        options.onError(
          'Trình duyệt đã chặn cửa sổ đăng nhập Google. Vui lòng cho phép Popup hoặc tắt Brave Shields cho trang web này.'
        );
      } else if (err?.type === 'popup_closed') {
        options.onCancel?.('Bạn đã đóng cửa sổ xác thực Google.');
      } else {
        options.onError(err?.message || err?.type || 'Không thể mở cửa sổ xác thực Google.');
      }
    },
  });
  tokenClient.requestAccessToken({ prompt: 'select_account' });
}

/**
 * Thực thi luồng OAuth Google dùng chung cho cả AuthPage và SettingsPage, giữ nguyên user-gesture khi có thể.
 */
export async function requestGoogleOAuthToken(options: RequestGoogleOAuthOptions): Promise<void> {
  if (isGoogleOAuthReady()) {
    launchGsiTokenClient(options);
    return;
  }

  const existingScript =
    typeof document !== 'undefined'
      ? (document.getElementById(GOOGLE_GSI_SCRIPT_ID) as HTMLScriptElement | null)
      : null;

  // Nếu script GSI đã bị chặn trước đó, gọi popup fallback ngay lập tức để giữ user-gesture
  if (existingScript?.dataset.gsiStatus === 'error') {
    openGoogleOAuthPopup(options);
    return;
  }

  const gsiLoaded = await ensureGoogleGsiScript();
  if (gsiLoaded && isGoogleOAuthReady()) {
    launchGsiTokenClient(options);
    return;
  }

  openGoogleOAuthPopup(options);
}
