import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';

/**
 * Google Authentication & Unified OAuth 2.0 Service for Memory Hub
 *
 * Supports:
 * 1. Persistent OAuth 2.0 Authorization Code + refresh_token on Web/Desktop (GIS initCodeClient + optional Client Secret)
 * 2. Persistent OAuth 2.0 Authorization Code + PKCE via Chrome Custom Tabs on Android (Capacitor Browser + App deep link)
 * 3. Automatic silent token refresh (via refresh_token first, or GIS silent prompt:'' fallback on web)
 * 4. Real per-service API health probes (Drive, Calendar, Gmail)
 */

export const GOOGLE_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/gmail.readonly',
] as const;

export const ANDROID_OAUTH_REDIRECT_URI = 'com.personal.memoryhub:/oauth2redirect';
export const ANDROID_LOOPBACK_PORT = 42813;
export const ANDROID_LOOPBACK_REDIRECT_URI = `http://127.0.0.1:${ANDROID_LOOPBACK_PORT}/oauth2redirect`;
export const ANDROID_PACKAGE_NAME = 'com.personal.memoryhub';
export const ANDROID_DEBUG_SHA1 = '23:CE:85:7E:35:45:9A:86:E7:D9:DD:1D:82:4B:73:BB:62:C5:FB:04';

export function isValidGoogleClientId(value: string | undefined | null): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return /^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(trimmed);
}

export interface GoogleUserProfile {
  email: string;
  name: string;
  picture?: string;
  sub: string;
}

export interface GoogleSignInResult {
  success: boolean;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  user?: GoogleUserProfile;
  error?: string;
  requiresReauth?: boolean;
  scopes?: string[];
}

export interface GoogleOAuthCredentials {
  clientId?: string;
  clientSecret?: string;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            callback: (response: {
              access_token?: string;
              error?: string;
              expires_in?: number;
              scope?: string;
            }) => void;
            error_callback?: (err: unknown) => void;
            prompt?: string;
          }) => {
            requestAccessToken: (options?: { prompt?: string; hint?: string }) => void;
          };
          initCodeClient: (config: {
            client_id: string;
            scope: string;
            ux_mode?: 'popup' | 'redirect';
            access_type?: 'offline' | 'online';
            prompt?: string;
            hint?: string;
            callback: (response: {
              code?: string;
              error?: string;
              scope?: string;
            }) => void;
            error_callback?: (err: unknown) => void;
          }) => {
            requestCode: () => void;
          };
          revoke: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

let gisScriptLoadingPromise: Promise<void> | null = null;

/**
 * Dynamically loads the official Google Identity Services client script (Web/Electron).
 */
export function loadGoogleIdentityServices(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisScriptLoadingPromise) {
    return gisScriptLoadingPromise;
  }

  gisScriptLoadingPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', (err) => reject(err));
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = (err) =>
      reject(new Error(`Failed to load Google Identity Services: ${String(err)}`));
    document.head.appendChild(script);
  });

  return gisScriptLoadingPromise;
}

/**
 * Fetches Google User Profile information using an active OAuth access token.
 */
export async function fetchGoogleUserProfile(accessToken: string): Promise<GoogleUserProfile> {
  const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to fetch Google user profile (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  return {
    email: data.email || '',
    name: data.name || data.given_name || data.email || 'Google User',
    picture: data.picture,
    sub: data.sub || '',
  };
}

/**
 * Extracts Google OAuth 2.0 Client ID (and optional Client Secret) from either:
 * - a plain Client ID string (`123456-abc.apps.googleusercontent.com`),
 * - a pasted Google Cloud Console JSON credentials file (`{ "web": { "client_id": "...", "client_secret": "..." } }`), or
 * - any pasted snippet containing an `.apps.googleusercontent.com` client ID.
 */
export function extractGoogleOAuthCredentials(raw: string): GoogleOAuthCredentials {
  const trimmed = raw.trim();
  if (!trimmed) return {};

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const container = parsed?.web || parsed?.installed || parsed;
      const clientId =
        typeof container?.client_id === 'string' && container.client_id.trim()
          ? container.client_id.trim()
          : typeof container?.clientId === 'string' && container.clientId.trim()
          ? container.clientId.trim()
          : undefined;
      const clientSecret =
        typeof container?.client_secret === 'string' && container.client_secret.trim()
          ? container.client_secret.trim()
          : typeof container?.clientSecret === 'string' && container.clientSecret.trim()
          ? container.clientSecret.trim()
          : undefined;
      if (clientId || clientSecret) {
        return { clientId, clientSecret };
      }
    } catch {
      // Fall through to regex extraction
    }
  }

  const idMatch = trimmed.match(/([0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com)/);
  const secretMatch = trimmed.match(/(GOCSPX-[a-zA-Z0-9_-]+)/);

  if (idMatch?.[1] || secretMatch?.[1]) {
    return {
      clientId: idMatch?.[1]?.trim(),
      clientSecret: secretMatch?.[1]?.trim(),
    };
  }

  if (!/\s/.test(trimmed) && trimmed.includes('.googleusercontent.com')) {
    return { clientId: trimmed };
  }

  return {};
}

export function extractGoogleClientId(raw: string): string | null {
  return extractGoogleOAuthCredentials(raw).clientId || null;
}

/**
 * Returns true if the OAuth access token is expired or within `bufferMs` (default 5 min) of expiry.
 */
export function isGoogleTokenExpiredOrExpiringSoon(
  tokenExpiresAt?: number,
  bufferMs = 5 * 60 * 1000
): boolean {
  if (!tokenExpiresAt || typeof tokenExpiresAt !== 'number') return false;
  return Date.now() + bufferMs >= tokenExpiresAt;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const verifier = base64UrlEncode(randomBytes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

/**
 * Exchanges an OAuth 2.0 Authorization Code for an access_token + permanent refresh_token.
 */
export async function exchangeGoogleAuthCodeForTokens(params: {
  code: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  codeVerifier?: string;
}): Promise<GoogleSignInResult> {
  const body = new URLSearchParams();
  body.set('code', params.code);
  body.set('client_id', params.clientId);
  body.set('redirect_uri', params.redirectUri);
  body.set('grant_type', 'authorization_code');
  if (params.clientSecret?.trim()) {
    body.set('client_secret', params.clientSecret.trim());
  }
  if (params.codeVerifier) {
    body.set('code_verifier', params.codeVerifier);
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      return {
        success: false,
        error:
          data.error_description ||
          data.error ||
          `Token exchange failed (HTTP ${res.status}). Check your Client ID / Client Secret.`,
      };
    }

    const accessToken: string = data.access_token;
    const refreshToken: string | undefined = data.refresh_token || undefined;
    const expiresInSec = Number(data.expires_in) || 3600;
    const tokenExpiresAt = Date.now() + expiresInSec * 1000;
    const grantedScopes =
      typeof data.scope === 'string' ? data.scope.split(' ') : [...GOOGLE_SCOPES];

    try {
      const user = await fetchGoogleUserProfile(accessToken);
      return {
        success: true,
        accessToken,
        refreshToken,
        tokenExpiresAt,
        user,
        scopes: grantedScopes,
      };
    } catch {
      return {
        success: true,
        accessToken,
        refreshToken,
        tokenExpiresAt,
        user: {
          email: 'google-user@memoryhub.app',
          name: 'Google Account User',
          sub: 'google-authenticated',
        },
        scopes: grantedScopes,
      };
    }
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Network error while exchanging Google authorization code.',
    };
  }
}

/**
 * Native Android (Capacitor) sign-in using OAuth 2.0 Authorization Code + PKCE in Chrome Custom Tabs.
 * - When using a Web OAuth Client ID (recommended & easiest): starts a temporary 127.0.0.1:42813
 *   loopback receiver in MainActivity so Google accepts the redirect URI without needing SHA-1/Android client setup.
 * - When using a dedicated Android OAuth Client ID: uses com.personal.memoryhub:/oauth2redirect directly.
 * Returns a real permanent refresh_token so Android never disconnects after 1 hour.
 */
async function signInWithGoogleNativeAndroid(options: {
  clientId: string;
  clientSecret?: string;
  useLoopbackRedirect: boolean;
  scopes: string[];
}): Promise<GoogleSignInResult> {
  const { verifier, challenge } = await generatePkcePair();
  const stateToken = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));

  const androidBridge = (window as unknown as {
    MemoryHubAndroidBridge?: {
      startOAuthLoopbackServer?: (port: number) => boolean;
      stopOAuthLoopbackServer?: () => void;
    };
  }).MemoryHubAndroidBridge;

  let redirectUri = ANDROID_OAUTH_REDIRECT_URI;
  let loopbackStarted = false;

  if (options.useLoopbackRedirect) {
    if (androidBridge?.startOAuthLoopbackServer) {
      loopbackStarted = Boolean(androidBridge.startOAuthLoopbackServer(ANDROID_LOOPBACK_PORT));
    }
    if (!loopbackStarted) {
      return {
        success: false,
        error:
          'Could not start local OAuth redirect server on Android. Rebuild/reinstall the latest APK or enter a dedicated Android OAuth Client ID.',
      };
    }
    redirectUri = ANDROID_LOOPBACK_REDIRECT_URI;
  }

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', options.clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', options.scopes.join(' '));
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', stateToken);

  return new Promise<GoogleSignInResult>((resolve) => {
    let settled = false;
    let handlingCallback = false;
    let urlHandle: { remove: () => Promise<void> } | null = null;
    let browserHandle: { remove: () => Promise<void> } | null = null;

    const onWindowCallback = (ev: Event) => {
      const detail = (ev as CustomEvent<{ url?: string }>).detail;
      if (detail?.url) {
        void handleCallbackUrl(detail.url);
      }
    };

    const cleanup = () => {
      urlHandle?.remove().catch(() => {});
      browserHandle?.remove().catch(() => {});
      window.removeEventListener('memoryhub-oauth-callback', onWindowCallback);
      if (loopbackStarted) {
        try {
          androidBridge?.stopOAuthLoopbackServer?.();
        } catch {
          // ignore
        }
      }
    };

    const finish = (result: GoogleSignInResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const handleCallbackUrl = async (rawUrl: string) => {
      if (settled || handlingCallback) return;
      if (!rawUrl || !rawUrl.startsWith(ANDROID_OAUTH_REDIRECT_URI)) return;
      handlingCallback = true;
      try {
        await Browser.close();
      } catch {
        // Ignore close errors
      }
      try {
        const parsed = new URL(rawUrl);
        const error = parsed.searchParams.get('error');
        if (error) {
          finish({ success: false, error: `Google sign-in denied: ${error}` });
          return;
        }
        const returnedState = parsed.searchParams.get('state');
        if (returnedState && returnedState !== stateToken) {
          finish({ success: false, error: 'OAuth state mismatch. Please try again.' });
          return;
        }
        const code = parsed.searchParams.get('code');
        if (!code) {
          finish({ success: false, error: 'Missing authorization code from Google.' });
          return;
        }
        const tokenRes = await exchangeGoogleAuthCodeForTokens({
          code,
          clientId: options.clientId,
          clientSecret: options.clientSecret,
          redirectUri,
          codeVerifier: verifier,
        });
        finish(tokenRes);
      } catch (err: any) {
        finish({ success: false, error: err?.message || 'Failed to parse OAuth callback.' });
      }
    };

    window.addEventListener('memoryhub-oauth-callback', onWindowCallback);

    Promise.all([
      CapacitorApp.addListener('appUrlOpen', (event) => {
        if (event.url) {
          void handleCallbackUrl(event.url);
        }
      }),
      Browser.addListener('browserFinished', () => {
        // Give appUrlOpen / loopback event a brief moment to deliver the redirect before assuming cancellation
        window.setTimeout(() => {
          if (!handlingCallback) {
            finish({ success: false, error: 'Google sign-in was cancelled.' });
          }
        }, 1500);
      }),
    ])
      .then(([uHandle, bHandle]) => {
        urlHandle = uHandle;
        browserHandle = bHandle;
        return Browser.open({ url: authUrl.toString() });
      })
      .catch((err: any) => {
        finish({
          success: false,
          error: err?.message || 'Could not open Chrome Custom Tab for Google Sign-In.',
        });
      });
  });
}

/**
 * Triggers Google Sign-In:
 * - On Android (Capacitor): OAuth 2.0 Auth Code + PKCE in Chrome Custom Tabs -> permanent refresh_token.
 * - On Web/Desktop with Client Secret: GIS initCodeClient (offline) -> permanent refresh_token.
 * - On Web/Desktop without Client Secret: GIS initTokenClient (1-hour access token + silent refresh fallback).
 */
export async function signInWithGoogleOAuth(
  clientId: string,
  customScopes?: string[],
  options?: {
    clientSecret?: string;
    androidClientId?: string;
    loginHint?: string;
  }
): Promise<GoogleSignInResult> {
  const scopes = customScopes && customScopes.length > 0 ? customScopes : [...GOOGLE_SCOPES];

  // Native Android path (Capacitor)
  if (Capacitor.isNativePlatform()) {
    const rawAndroidInput = options?.androidClientId?.trim() || '';
    const rawWebInput = clientId?.trim() || '';

    if (rawAndroidInput) {
      const cleanedAndroidId = extractGoogleClientId(rawAndroidInput) || rawAndroidInput;
      if (!isValidGoogleClientId(cleanedAndroidId)) {
        return {
          success: false,
          error:
            'Android OAuth Client ID looks invalid (must end with .apps.googleusercontent.com). Clear it to use your Web Client ID, or paste a valid Android OAuth Client ID.',
        };
      }
      return signInWithGoogleNativeAndroid({
        clientId: cleanedAndroidId,
        clientSecret: undefined,
        useLoopbackRedirect: false,
        scopes,
      });
    }

    const cleanedWebId = extractGoogleClientId(rawWebInput) || rawWebInput;
    if (!cleanedWebId) {
      return {
        success: false,
        error: 'Enter your Google OAuth Client ID in Settings first.',
      };
    }
    if (!isValidGoogleClientId(cleanedWebId)) {
      return {
        success: false,
        error:
          'Google OAuth Client ID looks invalid (must look like 123456-abc.apps.googleusercontent.com). Please copy the full Client ID from Google Cloud Console.',
      };
    }

    return signInWithGoogleNativeAndroid({
      clientId: cleanedWebId,
      clientSecret: options?.clientSecret,
      useLoopbackRedirect: true,
      scopes,
    });
  }

  const cleanClientId = extractGoogleClientId(clientId) || clientId?.trim();
  if (!cleanClientId) {
    return {
      success: false,
      error: 'Google Client ID is missing. Please enter your OAuth 2.0 Web Client ID in Settings.',
    };
  }
  if (!isValidGoogleClientId(cleanClientId)) {
    return {
      success: false,
      error:
        'Google OAuth Client ID looks invalid (must end with .apps.googleusercontent.com). Please verify the full Client ID in Google Cloud Console.',
    };
  }

  try {
    await loadGoogleIdentityServices();

    if (!window.google?.accounts?.oauth2) {
      return {
        success: false,
        error: 'Google Identity Services could not be initialized.',
      };
    }

    const scopeList = scopes.join(' ');
    const cleanSecret = options?.clientSecret?.trim();

    // Persistent Web/Desktop Authorization Code Flow (produces a permanent refresh_token!)
    if (cleanSecret && typeof window.google.accounts.oauth2.initCodeClient === 'function') {
      return new Promise((resolve) => {
        try {
          const codeClient = window.google!.accounts.oauth2.initCodeClient({
            client_id: cleanClientId,
            scope: scopeList,
            ux_mode: 'popup',
            access_type: 'offline',
            prompt: 'consent',
            hint: options?.loginHint,
            callback: async (response) => {
              if (response.error) {
                let friendly = `Google authorization failed: ${response.error}`;
                if (response.error === 'access_denied') {
                  friendly =
                    'Google Sign-In was denied. If your OAuth app is in Testing mode, add your email under Google Cloud Console → OAuth consent screen → Test users.';
                }
                resolve({ success: false, error: friendly });
                return;
              }
              if (!response.code) {
                resolve({ success: false, error: 'No authorization code received from Google.' });
                return;
              }
              const exchanged = await exchangeGoogleAuthCodeForTokens({
                code: response.code,
                clientId: cleanClientId,
                clientSecret: cleanSecret,
                redirectUri: 'postmessage',
              });
              resolve(exchanged);
            },
            error_callback: (err: any) => {
              const errType = err?.type || '';
              let friendly =
                typeof err === 'object' && err !== null ? JSON.stringify(err) : String(err);
              if (errType === 'popup_closed') {
                friendly = 'Google sign-in popup was closed before finishing. Please try again.';
              } else if (errType === 'popup_failed_to_open') {
                friendly =
                  'Google sign-in popup was blocked by your browser. Please allow popups and try again.';
              }
              resolve({ success: false, error: friendly });
            },
          });
          codeClient.requestCode();
        } catch (err: any) {
          resolve({
            success: false,
            error: err?.message || 'Failed to start Google persistent sign-in.',
          });
        }
      });
    }

    // Standard Web Implicit Token Flow (fallback when no Client Secret is provided)
    return new Promise((resolve) => {
      try {
        const client = window.google!.accounts.oauth2.initTokenClient({
          client_id: cleanClientId,
          scope: scopeList,
          hint: options?.loginHint,
          prompt: 'consent',
          callback: async (response) => {
            if (response.error) {
              let friendly = `Google authorization failed: ${response.error}`;
              if (response.error === 'access_denied') {
                friendly =
                  'Google Sign-In was denied. If your OAuth app is in Testing mode, add your email under Google Cloud Console → Google Auth Platform / OAuth consent screen → Test users.';
              }
              resolve({ success: false, error: friendly });
              return;
            }

            if (!response.access_token) {
              resolve({ success: false, error: 'No access token received from Google.' });
              return;
            }

            const accessToken = response.access_token;
            const expiresInSec = response.expires_in || 3600;
            const tokenExpiresAt = Date.now() + expiresInSec * 1000;
            const grantedScopes = response.scope ? response.scope.split(' ') : [...GOOGLE_SCOPES];

            try {
              const user = await fetchGoogleUserProfile(accessToken);
              resolve({
                success: true,
                accessToken,
                tokenExpiresAt,
                user,
                scopes: grantedScopes,
              });
            } catch {
              resolve({
                success: true,
                accessToken,
                tokenExpiresAt,
                user: {
                  email: 'google-user@memoryhub.app',
                  name: 'Google Account User',
                  sub: 'google-authenticated',
                },
                scopes: grantedScopes,
              });
            }
          },
          error_callback: (err: any) => {
            const errType = err?.type || '';
            let friendly =
              typeof err === 'object' && err !== null ? JSON.stringify(err) : String(err);
            if (errType === 'popup_closed') {
              friendly = 'Google sign-in popup was closed before finishing. Please try again.';
            } else if (errType === 'popup_failed_to_open') {
              friendly =
                'Google sign-in popup was blocked by your browser. Please allow popups for this site and click Connect again.';
            }
            resolve({ success: false, error: friendly });
          },
        });

        client.requestAccessToken();
      } catch (err: any) {
        resolve({
          success: false,
          error: err?.message || 'Failed to request Google access token.',
        });
      }
    });
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to load Google authentication.',
    };
  }
}

/**
 * Automatically refreshes the Google OAuth access token without disconnecting the user:
 * 1. If a `refreshToken` is stored, exchanges it directly via Google's token endpoint (works silently on Web, Electron, and Android).
 * 2. Otherwise (Web/Desktop without Client Secret), attempts a silent GIS `prompt: ''` refresh using the user's email hint.
 */
export async function refreshGoogleAccessToken(params: {
  clientId: string;
  clientSecret?: string;
  androidClientId?: string;
  refreshToken?: string;
  loginHint?: string;
  scopes?: string[];
}): Promise<GoogleSignInResult> {
  // Path 1: Permanent OAuth refresh_token exchange (zero popups, works everywhere)
  if (params.refreshToken?.trim()) {
    const isNative = Capacitor.isNativePlatform();
    const effectiveClientId = isNative
      ? extractGoogleClientId(params.androidClientId || '') ||
        params.androidClientId?.trim() ||
        extractGoogleClientId(params.clientId) ||
        params.clientId.trim()
      : extractGoogleClientId(params.clientId) || params.clientId.trim();

    const body = new URLSearchParams();
    body.set('client_id', effectiveClientId);
    body.set('refresh_token', params.refreshToken.trim());
    body.set('grant_type', 'refresh_token');
    const usingDedicatedAndroidId = isNative && Boolean(params.androidClientId?.trim());
    if (!usingDedicatedAndroidId && params.clientSecret?.trim()) {
      body.set('client_secret', params.clientSecret.trim());
    }

    try {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = await res.json();
      if (!res.ok || !data.access_token) {
        const isRevoked =
          data.error === 'invalid_grant' ||
          res.status === 400 ||
          res.status === 401;
        return {
          success: false,
          requiresReauth: isRevoked,
          error:
            data.error_description ||
            data.error ||
            `Failed to refresh Google token (HTTP ${res.status}).`,
        };
      }

      const expiresInSec = Number(data.expires_in) || 3600;
      return {
        success: true,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || params.refreshToken,
        tokenExpiresAt: Date.now() + expiresInSec * 1000,
        scopes:
          typeof data.scope === 'string'
            ? data.scope.split(' ')
            : params.scopes || [...GOOGLE_SCOPES],
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Network error refreshing Google token.',
      };
    }
  }

  // Path 2: Silent GIS fallback on Web (when user signed in without Client Secret)
  if (Capacitor.isNativePlatform() || typeof window === 'undefined') {
    return {
      success: false,
      requiresReauth: true,
      error: 'No refresh token available. Please reconnect Google.',
    };
  }

  const cleanClientId = extractGoogleClientId(params.clientId) || params.clientId?.trim();
  if (!cleanClientId) {
    return { success: false, requiresReauth: true, error: 'Missing Google Client ID.' };
  }

  try {
    await loadGoogleIdentityServices();
    if (!window.google?.accounts?.oauth2) {
      return { success: false, error: 'Google Identity Services unavailable.' };
    }

    const scopeList = (
      params.scopes && params.scopes.length > 0 ? params.scopes : [...GOOGLE_SCOPES]
    ).join(' ');

    return await new Promise<GoogleSignInResult>((resolve) => {
      let done = false;
      const finish = (r: GoogleSignInResult) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(r);
      };

      const timer = window.setTimeout(() => {
        finish({ success: false, error: 'Silent Google token refresh timed out.' });
      }, 12000);

      try {
        const client = window.google!.accounts.oauth2.initTokenClient({
          client_id: cleanClientId,
          scope: scopeList,
          hint: params.loginHint,
          prompt: '',
          callback: (response) => {
            if (response.error || !response.access_token) {
              finish({
                success: false,
                requiresReauth: true,
                error: response.error || 'Silent refresh failed.',
              });
              return;
            }
            const expiresInSec = response.expires_in || 3600;
            finish({
              success: true,
              accessToken: response.access_token,
              tokenExpiresAt: Date.now() + expiresInSec * 1000,
              scopes: response.scope ? response.scope.split(' ') : params.scopes,
            });
          },
          error_callback: () => {
            finish({ success: false, error: 'Silent refresh blocked by browser.' });
          },
        });
        client.requestAccessToken({ prompt: '', hint: params.loginHint });
      } catch (err: any) {
        finish({ success: false, error: err?.message || 'Silent refresh error.' });
      }
    });
  } catch (err: any) {
    return { success: false, error: err?.message || 'Could not load GIS for refresh.' };
  }
}

/**
 * Validates a manually supplied access token by retrieving the user's profile.
 */
export async function validateGoogleAccessToken(accessToken: string): Promise<GoogleSignInResult> {
  if (!accessToken || !accessToken.trim()) {
    return { success: false, error: 'No access token provided.' };
  }

  try {
    const user = await fetchGoogleUserProfile(accessToken.trim());
    return {
      success: true,
      accessToken: accessToken.trim(),
      tokenExpiresAt: Date.now() + 3600 * 1000,
      user,
      scopes: [...GOOGLE_SCOPES],
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Invalid or expired Google access token.',
    };
  }
}

export interface GoogleServiceProbeResult {
  connected: boolean;
  error?: string;
}

export interface GoogleServicesHealth {
  drive: GoogleServiceProbeResult;
  calendar: GoogleServiceProbeResult;
  gmail: GoogleServiceProbeResult;
}

/**
 * Probes Drive, Calendar, and Gmail APIs directly using the active OAuth token
 * so service status dots reflect real API reachability, granted scopes, and token validity.
 */
export async function checkGoogleServicesHealth(
  accessToken: string,
  signal?: AbortSignal
): Promise<GoogleServicesHealth> {
  const token = (accessToken || '').trim();
  if (!token) {
    return {
      drive: { connected: false, error: 'Not signed in' },
      calendar: { connected: false, error: 'Not signed in' },
      gmail: { connected: false, error: 'Not signed in' },
    };
  }

  const probe = async (url: string): Promise<GoogleServiceProbeResult> => {
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal,
      });
      if (res.ok) return { connected: true };
      if (res.status === 401) return { connected: false, error: 'Token expired or invalid' };
      if (res.status === 403) return { connected: false, error: 'Scope missing or API disabled' };
      return { connected: false, error: `HTTP ${res.status}` };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { connected: false, error: 'Cancelled' };
      }
      return { connected: false, error: err?.message || 'Network error' };
    }
  };

  const [drive, calendar, gmail] = await Promise.all([
    probe('https://www.googleapis.com/drive/v3/about?fields=user'),
    probe('https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1'),
    probe('https://gmail.googleapis.com/gmail/v1/users/me/profile'),
  ]);

  return { drive, calendar, gmail };
}

/**
 * Revokes the Google OAuth access/refresh token.
 */
export function revokeGoogleAccessToken(token: string): Promise<void> {
  return new Promise((resolve) => {
    if (!token) {
      resolve();
      return;
    }
    if (!Capacitor.isNativePlatform() && typeof window !== 'undefined' && window.google?.accounts?.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(token, () => resolve());
        return;
      } catch {
        // Fall through to REST revoke
      }
    }
    fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
      .catch(() => {})
      .finally(() => resolve());
  });
}
