import { describe, expect, it } from 'vitest';
import { LichessAuth, base64Url, buildAuthorizeUrl, generatePkce, randomState, redirectUri, s256 } from '../../src/core/auth';
import type { CallbackResult, Loopback, MetaStore, SecretStore } from '../../src/core/auth';
import { LichessApi } from '../../src/core/lichess';
import { FallbackSecretStore } from '../../src/data/secrets';
import { MockHttp, res } from './mocks';

class MemMeta implements MetaStore {
  m = new Map<string, unknown>();
  async get(k: string) {
    return this.m.get(k);
  }
  async set(k: string, v: unknown) {
    this.m.set(k, v);
  }
  async delete(k: string) {
    this.m.delete(k);
  }
}
class MemSecrets implements SecretStore {
  m = new Map<string, string>();
  async get(k: string) {
    return this.m.get(k) ?? null;
  }
  async set(k: string, v: string) {
    this.m.set(k, v);
  }
  async delete(k: string) {
    this.m.delete(k);
  }
  isSecure() {
    return true;
  }
}

/** Plays the browser: answers with whatever `reply` makes out of the authorize URL. */
function setup(reply: (authorizeUrl: URL) => CallbackResult | Error = (u) => ({ code: 'CODE', state: u.searchParams.get('state')! })) {
  const http = new MockHttp();
  const meta = new MemMeta();
  const secrets = new MemSecrets();
  const opened: URL[] = [];
  // wait() is called before the browser opens (the server must already listen), so it resolves once openUrl ran
  let answer: (r: CallbackResult | Error) => void = () => {};
  const loopback: Loopback & { cancelled: number } = {
    cancelled: 0,
    prepare: async () => 41234,
    wait: () =>
      new Promise((resolve, reject) => {
        answer = (r) => (r instanceof Error ? reject(r) : resolve(r));
      }),
    cancel: async () => void loopback.cancelled++,
  };
  http.routes.push((m, url, h, body) => {
    if (m === 'POST' && url === 'https://lichess.org/api/token') return res(200, JSON.stringify({ token_type: 'Bearer', access_token: 'lio_NEW', expires_in: 31536000 }));
    if (m === 'GET' && url === 'https://lichess.org/api/account') return h.Authorization === 'Bearer lio_NEW' || h.Authorization === 'Bearer lip_manual' ? res(200, '{"id":"henrik","username":"Henrik"}') : res(401);
    if (m === 'DELETE' && url === 'https://lichess.org/api/token') return res(204);
    if (url.startsWith('https://explorer.lichess.ovh/')) return res(401);
    void body;
    return undefined;
  });
  const auth = new LichessAuth({
    http,
    meta,
    secrets,
    loopback,
    openUrl: async (u) => {
      const url = new URL(u);
      opened.push(url);
      answer(reply(url));
    },
    lang: () => 'da',
  });
  return { auth, http, meta, secrets, opened, loopback };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
/** PKCE hashing is genuinely async, so wait for a condition instead of a fixed number of ticks. */
async function until(cond: () => unknown) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(cond()).toBeTruthy();
}

describe('PKCE', () => {
  it('matches the RFC 7636 test vector', async () => {
    expect(await s256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('makes a 43 char URL-safe verifier whose challenge is its S256', async () => {
    const p = await generatePkce();
    expect(p.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.challenge).toBe(await s256(p.verifier));
    expect((await generatePkce()).verifier).not.toBe(p.verifier);
  });
  it('base64url has no padding or unsafe characters', () => {
    expect(base64Url(new Uint8Array([251, 255, 254]))).toBe('-__-');
    expect(randomState()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe('authorize URL', () => {
  it('has exactly the parameters Lichess documents and no scope', () => {
    const u = new URL(buildAuthorizeUrl({ redirectUri: redirectUri(5555), challenge: 'CH', state: 'ST' }));
    expect(u.origin + u.pathname).toBe('https://lichess.org/oauth');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'chessbloom',
      redirect_uri: 'http://127.0.0.1:5555/callback',
      code_challenge_method: 'S256',
      code_challenge: 'CH',
      state: 'ST',
    });
  });
});

describe('login', () => {
  it('runs the whole flow: authorize, exchange with the verifier, username, secure storage', async () => {
    const t = setup();
    await t.auth.init();
    await t.auth.login();
    await tick();
    const authz = t.opened[0]!;
    expect(authz.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:41234/callback');
    const post = t.http.calls.find((c) => c.method === 'POST')!;
    const form = new URLSearchParams(post.body);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('CODE');
    expect(form.get('client_id')).toBe('chessbloom');
    expect(form.get('redirect_uri')).toBe('http://127.0.0.1:41234/callback');
    expect(await s256(form.get('code_verifier')!)).toBe(authz.searchParams.get('code_challenge'));
    expect(post.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(t.auth.token).toBe('lio_NEW');
    expect(t.secrets.m.get('lichess-token')).toBe('lio_NEW');
    expect(t.auth.state).toMatchObject({ phase: 'in', username: 'Henrik', problem: undefined });
    expect(t.http.calls.find((c) => c.url.endsWith('/api/account'))!.headers.Authorization).toBe('Bearer lio_NEW');
  });

  it('rejects a callback with the wrong state and never exchanges the code', async () => {
    const t = setup(() => ({ code: 'CODE', state: 'forged' }));
    await t.auth.init();
    await t.auth.login();
    expect(t.http.count('POST', '/api/token')).toBe(0);
    expect(t.auth.state).toMatchObject({ phase: 'out', problem: 'failed' });
    expect(t.auth.token).toBeUndefined();
  });

  it('treats access_denied as a calm cancel', async () => {
    const t = setup((u) => ({ error: 'access_denied', state: u.searchParams.get('state')! }));
    await t.auth.init();
    await t.auth.login();
    expect(t.auth.state).toMatchObject({ phase: 'out', problem: 'denied' });
  });

  it('reports a timeout, and a failed exchange, without storing anything', async () => {
    const t = setup(() => new Error('timeout'));
    await t.auth.init();
    await t.auth.login();
    expect(t.auth.state).toMatchObject({ phase: 'out', problem: 'timeout' });
    const u = setup();
    u.http.routes.unshift((m, url) => (m === 'POST' && url.endsWith('/api/token') ? res(400, '{"error":"invalid_grant"}') : undefined));
    await u.auth.init();
    await u.auth.login();
    expect(u.auth.state).toMatchObject({ phase: 'out', problem: 'failed' });
    expect(u.secrets.m.size).toBe(0);
  });

  it('says so when there is no loopback (plain browser)', async () => {
    const t = setup();
    const auth = new LichessAuth({ http: t.http, meta: t.meta, secrets: t.secrets, openUrl: async () => {} });
    await auth.init();
    await auth.login();
    expect(auth.state.problem).toBe('unsupported');
  });

  it('can be cancelled while waiting', async () => {
    const t = setup();
    let release!: (r: CallbackResult) => void;
    t.loopback.wait = () => new Promise((r) => (release = r));
    await t.auth.init();
    const p = t.auth.login();
    await until(() => release);
    expect(t.auth.state.phase).toBe('signing-in');
    await t.auth.cancelLogin();
    expect(t.loopback.cancelled).toBe(1);
    expect(t.auth.state.phase).toBe('out');
    release({ code: 'late', state: 'x' });
    await p;
    expect(t.auth.state.phase).toBe('out');
    expect(t.http.count('POST', '/api/token')).toBe(0);
  });
});

describe('logout', () => {
  it('revokes at Lichess and forgets everything locally', async () => {
    const t = setup();
    await t.auth.init();
    await t.auth.login();
    await tick();
    await t.auth.logout();
    const del = t.http.calls.find((c) => c.method === 'DELETE')!;
    expect(del.url).toBe('https://lichess.org/api/token');
    expect(del.headers.Authorization).toBe('Bearer lio_NEW');
    expect(t.auth.token).toBeUndefined();
    expect(t.secrets.m.size).toBe(0);
    expect(t.meta.m.has('lichessUsername')).toBe(false);
    expect(t.auth.state.phase).toBe('out');
  });
  it('still logs out locally when revoking fails (offline)', async () => {
    const t = setup();
    await t.auth.init();
    await t.auth.login();
    await tick();
    t.http.request = async () => {
      throw new Error('offline');
    };
    await t.auth.logout();
    expect(t.auth.state.phase).toBe('out');
    expect(t.secrets.m.size).toBe(0);
  });
  it('does not revoke a manually pasted personal token', async () => {
    const t = setup();
    await t.auth.init();
    await t.auth.setManualToken('  lip_manual ');
    expect(t.secrets.m.get('lichess-token')).toBe('lip_manual');
    expect(t.auth.state).toMatchObject({ phase: 'in', username: 'Henrik' });
    await t.auth.logout();
    expect(t.http.count('DELETE', '/api/token')).toBe(0);
    expect(t.auth.state.phase).toBe('out');
  });
  it('rejects a manual token Lichess does not know', async () => {
    const t = setup();
    await t.auth.init();
    await t.auth.setManualToken('lip_bad');
    expect(t.auth.state).toMatchObject({ phase: 'out', problem: 'invalidToken' });
    expect(t.secrets.m.size).toBe(0);
  });
});

describe('401 handling', () => {
  it('logs out quietly and retries the call anonymously', async () => {
    const t = setup();
    await t.auth.init();
    await t.auth.login();
    await tick();
    const api = new LichessApi(t.http, { token: () => t.auth.token, onUnauthorized: () => void t.auth.handleUnauthorized() });
    t.http.routes.unshift((_m, url, h) => {
      if (!url.includes('/api/study/by/')) return undefined;
      return h.Authorization ? res(401) : res(200, '{"id":"abcdefgh","name":"S","createdAt":1,"updatedAt":2}\n');
    });
    const list = await api.listStudies('someone');
    expect(list).toHaveLength(1);
    expect(t.auth.token).toBeUndefined();
    expect(t.auth.state).toMatchObject({ phase: 'out', problem: undefined });
    expect(t.secrets.m.size).toBe(0);
    expect(t.http.count('DELETE', '/api/token')).toBe(0); // already dead: nothing to revoke
  });
  it('an anonymous 401 (explorer without login) changes nothing and surfaces as an error', async () => {
    const t = setup();
    await t.auth.init();
    const api = new LichessApi(t.http, { token: () => t.auth.token, onUnauthorized: () => void t.auth.handleUnauthorized() });
    await expect(api.explorer('fen')).rejects.toMatchObject({ status: 401 });
    expect(t.http.calls).toHaveLength(1);
  });
});

describe('startup and migration', () => {
  it('moves a plain-text token from the database into secure storage and deletes it there', async () => {
    const t = setup();
    t.meta.m.set('lichessToken', 'lip_old');
    await t.auth.init();
    expect(t.secrets.m.get('lichess-token')).toBe('lip_old');
    expect(t.meta.m.has('lichessToken')).toBe(false);
    expect(t.auth.token).toBe('lip_old');
    expect(t.auth.state.ready).toBe(true);
  });
  it('just deletes an empty legacy value', async () => {
    const t = setup();
    t.meta.m.set('lichessToken', '');
    await t.auth.init();
    expect(t.meta.m.has('lichessToken')).toBe(false);
    expect(t.auth.state.phase).toBe('out');
  });
  it('restores a stored login with its cached name, then checks it', async () => {
    const t = setup();
    t.secrets.m.set('lichess-token', 'lio_NEW');
    t.meta.m.set('lichessUsername', 'Cached');
    await t.auth.init();
    expect(t.auth.state).toMatchObject({ phase: 'in', username: 'Cached' });
    await tick();
    expect(t.auth.state.username).toBe('Henrik');
  });
  it('a stored token that Lichess no longer accepts is dropped by the first call that uses it', async () => {
    const t = setup();
    t.secrets.m.set('lichess-token', 'lio_dead');
    await t.auth.init();
    const api = new LichessApi(t.http, { token: () => t.auth.token, onUnauthorized: () => void t.auth.handleUnauthorized() });
    t.http.routes.unshift((_m, url, h) => (url.includes('/api/study/') ? (h.Authorization ? res(401) : res(200, '')) : undefined));
    await api.listStudies('x');
    expect(t.auth.state.phase).toBe('out');
  });
  it('never blocks the app when the stores break', async () => {
    const t = setup();
    t.secrets.get = async () => {
      throw new Error('boom');
    };
    await t.auth.init();
    expect(t.auth.state).toMatchObject({ ready: true, phase: 'out' });
  });
});

describe('keychain fallback', () => {
  const broken = {
    get: async () => {
      throw new Error('no secret service');
    },
    set: async () => {
      throw new Error('no secret service');
    },
    delete: async () => {
      throw new Error('no secret service');
    },
  };
  it('keeps the token in local data when the keychain is unavailable, and says so', async () => {
    const meta = new MemMeta();
    const store = new FallbackSecretStore(broken, meta);
    await store.set('k', 'v');
    expect(meta.m.get('secret:k')).toBe('v');
    expect(await store.get('k')).toBe('v');
    expect(store.isSecure()).toBe(false);
    await store.delete('k');
    expect(await store.get('k')).toBeNull();
  });
  it('works without any keychain at all (browser)', async () => {
    const store = new FallbackSecretStore(undefined, new MemMeta());
    expect(store.isSecure()).toBe(false);
    await store.set('k', 'v');
    expect(await store.get('k')).toBe('v');
  });
  it('moves a locally kept token into the keychain once it is available again', async () => {
    const meta = new MemMeta();
    meta.m.set('secret:k', 'v');
    const kc = new MemSecrets();
    const store = new FallbackSecretStore(kc, meta);
    expect(await store.get('k')).toBe('v');
    expect(kc.m.get('k')).toBe('v');
    expect(meta.m.has('secret:k')).toBe(false);
    expect(store.isSecure()).toBe(true);
  });
  it('the whole login still works on the fallback', async () => {
    const t = setup();
    const meta = t.meta;
    let answer!: (r: CallbackResult) => void;
    const loopback: Loopback = {
      prepare: async () => 41234,
      wait: () => new Promise((r) => (answer = r)),
      cancel: async () => {},
    };
    const auth = new LichessAuth({
      http: t.http,
      meta,
      secrets: new FallbackSecretStore(broken, meta),
      loopback,
      openUrl: async (u) => answer({ code: 'C', state: new URL(u).searchParams.get('state')! }),
    });
    await auth.init();
    await auth.login();
    await tick();
    expect(auth.token).toBe('lio_NEW');
    expect(auth.state.secure).toBe(false);
    expect(meta.m.get('secret:lichess-token')).toBe('lio_NEW');
  });
});
