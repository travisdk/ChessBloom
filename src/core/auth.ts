import { LICHESS_BASE } from './config';
import type { HttpClient } from './lichess';

/** Lichess accepts any unique id for public clients (no registration, no secret). */
export const LICHESS_CLIENT_ID = 'chessbloom';
/** How long we wait for the user to finish in the browser. */
export const LOGIN_TIMEOUT_S = 180;
export const CALLBACK_PATH = '/callback';

const TOKEN_KEY = 'lichess-token';
const SOURCE_KEY = 'lichessTokenSource';
const USERNAME_KEY = 'lichessUsername';
const LEGACY_TOKEN_KEY = 'lichessToken';

// ---------------------------------------------------------------- PKCE

export type RandomBytes = (n: number) => Uint8Array;
export const cryptoRandom: RandomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

export function base64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

/** 32 random bytes -> 43 URL-safe characters (RFC 7636 allows 43-128). */
export async function generatePkce(random: RandomBytes = cryptoRandom): Promise<Pkce> {
  const verifier = base64Url(random(32));
  return { verifier, challenge: await s256(verifier) };
}

export const randomState = (random: RandomBytes = cryptoRandom) => base64Url(random(16));

export const redirectUri = (port: number) => `http://127.0.0.1:${port}${CALLBACK_PATH}`;

/** No scopes: the opening explorer only needs a valid token. */
export function buildAuthorizeUrl(a: { redirectUri: string; challenge: string; state: string; clientId?: string }): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: a.clientId ?? LICHESS_CLIENT_ID,
    redirect_uri: a.redirectUri,
    code_challenge_method: 'S256',
    code_challenge: a.challenge,
    state: a.state,
  });
  return `${LICHESS_BASE}/oauth?${q}`;
}

// ---------------------------------------------------------------- ports

/** Secure storage for the token: the OS keychain, with a local fallback behind it. */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** False once we had to fall back to plain local storage. */
  isSecure(): boolean;
}

/** Small key/value store for non-secret login facts (username, token source) and the legacy token. */
export interface MetaStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface CallbackResult {
  code?: string;
  state?: string;
  error?: string;
}
/** The desktop side of the redirect: a temporary loopback server. */
export interface Loopback {
  prepare(): Promise<number>;
  /** Rejects with Error('timeout') or Error('cancelled'). */
  wait(timeoutSeconds: number, lang: string): Promise<CallbackResult>;
  cancel(): Promise<void>;
}

export type LoginProblem = 'timeout' | 'denied' | 'failed' | 'unsupported' | 'invalidToken';

export interface AuthState {
  /** false until the stored token has been looked up at startup. */
  ready: boolean;
  phase: 'out' | 'signing-in' | 'in';
  username?: string;
  /** Bumps on every token change so screens can reload what depends on being logged in. */
  rev: number;
  problem?: LoginProblem;
  /** false when the keychain is unavailable and the token sits in local app data. */
  secure: boolean;
}

export interface AuthDeps {
  http: HttpClient;
  secrets: SecretStore;
  meta: MetaStore;
  loopback?: Loopback;
  openUrl(url: string): Promise<void>;
  lang?: () => string;
  random?: RandomBytes;
  timeoutSeconds?: number;
}

type Source = 'oauth' | 'manual';

export class LichessAuth {
  private tokenValue: string | undefined;
  private source: Source = 'oauth';
  private current: AuthState = { ready: false, phase: 'out', rev: 0, secure: true };
  private listeners = new Set<() => void>();
  private attempt = 0;

  constructor(private readonly d: AuthDeps) {}

  get token(): string | undefined {
    return this.tokenValue;
  }
  get state(): AuthState {
    return this.current;
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(patch: Partial<AuthState>, tokenChanged = false) {
    this.current = {
      ...this.current,
      ...patch,
      secure: this.d.secrets.isSecure(),
      rev: this.current.rev + (tokenChanged ? 1 : 0),
    };
    for (const l of this.listeners) l();
  }

  /** Startup: move an old plain-text token into secure storage, then load whatever is stored. */
  async init(): Promise<void> {
    try {
      const legacy = await this.d.meta.get(LEGACY_TOKEN_KEY);
      if (legacy !== undefined) {
        if (typeof legacy === 'string' && legacy.trim()) {
          await this.d.secrets.set(TOKEN_KEY, legacy.trim());
          await this.d.meta.set(SOURCE_KEY, 'manual');
        }
        await this.d.meta.delete(LEGACY_TOKEN_KEY);
      }
      const stored = await this.d.secrets.get(TOKEN_KEY);
      if (stored) {
        this.tokenValue = stored;
        this.source = (await this.d.meta.get(SOURCE_KEY)) === 'manual' ? 'manual' : 'oauth';
        const name = await this.d.meta.get(USERNAME_KEY);
        this.set({ ready: true, phase: 'in', username: typeof name === 'string' ? name : undefined }, true);
        void this.refreshUsername();
        return;
      }
    } catch {
      /* a broken store must never block the app: continue logged out */
    }
    this.set({ ready: true, phase: 'out' }, true);
  }

  /** Ask Lichess who the token belongs to. A 401 means the token is dead. */
  private async refreshUsername(): Promise<boolean> {
    const token = this.tokenValue;
    if (!token) return false;
    try {
      const res = await this.d.http.request('GET', `${LICHESS_BASE}/api/account`, {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      });
      if (res.status === 401) return false;
      if (res.status === 200) {
        const name = (JSON.parse(await res.text()) as { username?: string }).username;
        if (name && this.tokenValue === token) {
          await this.d.meta.set(USERNAME_KEY, name);
          this.set({ username: name });
        }
      }
    } catch {
      /* offline: keep the token and the cached name */
    }
    return true;
  }

  async login(): Promise<void> {
    if (this.current.phase === 'signing-in') return;
    const lb = this.d.loopback;
    if (!lb) {
      this.set({ problem: 'unsupported' });
      return;
    }
    const mine = ++this.attempt;
    this.set({ phase: 'signing-in', problem: undefined });
    const fail = (problem?: LoginProblem) => {
      if (mine === this.attempt) this.set({ phase: this.tokenValue ? 'in' : 'out', problem });
    };
    try {
      const pkce = await generatePkce(this.d.random);
      const state = randomState(this.d.random);
      const redirect = redirectUri(await lb.prepare());
      const waiting = lb.wait(this.d.timeoutSeconds ?? LOGIN_TIMEOUT_S, this.d.lang?.() ?? 'en');
      waiting.catch(() => undefined); // handled below; avoids an unhandled rejection if opening fails first
      await this.d.openUrl(buildAuthorizeUrl({ redirectUri: redirect, challenge: pkce.challenge, state }));
      const cb = await waiting;
      if (mine !== this.attempt) return;
      if (cb.error) return fail(cb.error === 'access_denied' ? 'denied' : 'failed');
      if (!cb.code || cb.state !== state) return fail('failed'); // wrong state: not our request
      const token = await this.exchange(cb.code, pkce.verifier, redirect);
      if (mine !== this.attempt) return;
      if (!token) return fail('failed');
      await this.d.secrets.set(TOKEN_KEY, token);
      await this.d.meta.set(SOURCE_KEY, 'oauth');
      this.tokenValue = token;
      this.source = 'oauth';
      this.set({ phase: 'in', problem: undefined, username: undefined }, true);
      await this.d.meta.delete(USERNAME_KEY);
      void this.refreshUsername();
    } catch (e) {
      fail(e instanceof Error && e.message === 'timeout' ? 'timeout' : e instanceof Error && e.message === 'cancelled' ? undefined : 'failed');
    }
  }

  private async exchange(code: string, verifier: string, redirect: string): Promise<string | undefined> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirect,
      client_id: LICHESS_CLIENT_ID,
    }).toString();
    const res = await this.d.http.request('POST', `${LICHESS_BASE}/api/token`, { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body);
    if (res.status !== 200) return undefined;
    const j = JSON.parse(await res.text()) as { access_token?: string };
    return j.access_token || undefined;
  }

  /** The user closed the waiting state themselves. */
  async cancelLogin(): Promise<void> {
    if (this.current.phase !== 'signing-in') return;
    this.attempt++;
    await this.d.loopback?.cancel().catch(() => undefined);
    this.set({ phase: this.tokenValue ? 'in' : 'out', problem: undefined });
  }

  /** Revoke the token at Lichess (best effort) and forget it locally. */
  async logout(): Promise<void> {
    const token = this.tokenValue;
    const revoke = token && this.source === 'oauth';
    await this.clear();
    if (revoke) {
      try {
        await this.d.http.request('DELETE', `${LICHESS_BASE}/api/token`, { Authorization: `Bearer ${token}` });
      } catch {
        /* offline: the token is gone locally; it can be revoked on lichess.org later */
      }
    }
  }

  /** A call came back 401 with our token: we are logged out, quietly. */
  async handleUnauthorized(): Promise<void> {
    if (this.tokenValue) await this.clear();
  }

  /** Advanced: a personal token pasted by the user. Stored exactly like the login token. */
  async setManualToken(raw: string): Promise<void> {
    const token = raw.trim();
    if (!token) return this.clear();
    await this.d.secrets.set(TOKEN_KEY, token);
    await this.d.meta.set(SOURCE_KEY, 'manual');
    await this.d.meta.delete(USERNAME_KEY);
    this.tokenValue = token;
    this.source = 'manual';
    this.set({ phase: 'in', problem: undefined, username: undefined }, true);
    if (!(await this.refreshUsername())) {
      await this.clear();
      this.set({ problem: 'invalidToken' });
    }
  }

  private async clear(): Promise<void> {
    this.attempt++;
    this.tokenValue = undefined;
    this.set({ phase: 'out', username: undefined, problem: undefined }, true);
    await Promise.allSettled([this.d.secrets.delete(TOKEN_KEY), this.d.meta.delete(USERNAME_KEY), this.d.meta.delete(SOURCE_KEY)]);
    this.set({});
  }
}
