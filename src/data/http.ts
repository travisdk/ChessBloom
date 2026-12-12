import type { HttpClient, HttpResponse } from '../core/lichess';
import { isTauri } from './drivers';

const USER_AGENT = 'ChessBloom/0.1 (open source chess opening trainer)';

/** HTTP for Lichess calls: Tauri's HTTP plugin on desktop (no CORS, real User-Agent), fetch in a browser. */
export function createHttp(): HttpClient {
  return {
    async request(method, url, headers = {}, body): Promise<HttpResponse> {
      if (isTauri()) {
        const { fetch } = await import('@tauri-apps/plugin-http');
        const r = await fetch(url, { method, body, headers: { 'User-Agent': USER_AGENT, ...headers } });
        return { status: r.status, headers: r.headers, text: () => r.text() };
      }
      const r = await fetch(url, { method, headers, body });
      return { status: r.status, headers: r.headers, text: () => r.text() };
    },
  };
}

/** Open a link in the user's own browser. */
export async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}
