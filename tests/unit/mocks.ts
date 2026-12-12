import type { HttpClient, HttpResponse } from '../../src/core/lichess';
import { INDEXER_MAX_STUDY_ATTEMPTS } from '../../src/core/config';
import type { ChapterRow, IndexStore, StudyRow } from '../../src/core/indexer';

export function res(status: number, body = '', headers: Record<string, string> = {}): HttpResponse {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => h.get(n.toLowerCase()) ?? null }, text: async () => body };
}

export interface MockRoute {
  (method: string, url: string, headers: Record<string, string>, body?: string): HttpResponse | undefined;
}

export class MockHttp implements HttpClient {
  calls: { method: string; url: string; headers: Record<string, string>; body?: string }[] = [];
  routes: MockRoute[] = [];
  async request(method: 'GET' | 'HEAD' | 'POST' | 'DELETE', url: string, headers: Record<string, string> = {}, body?: string) {
    this.calls.push({ method, url, headers, body });
    for (const r of this.routes) {
      const out = r(method, url, headers, body);
      if (out) return out;
    }
    return res(404);
  }
  count(method: string, part: string) {
    return this.calls.filter((c) => c.method === method && c.url.includes(part)).length;
  }
}

export class MemoryIndexStore implements IndexStore {
  studies = new Map<string, StudyRow>();
  chapters = new Map<string, ChapterRow[]>();
  listed = new Map<string, number>();
  async getStudy(id: string) {
    return this.studies.get(id);
  }
  async putStudy(row: StudyRow) {
    this.studies.set(row.id, { ...row });
  }
  async pendingStudies(author?: string) {
    return [...this.studies.values()]
      .filter((s) => (author === undefined || s.author === author) && (s.state === 'pending' || (s.state === 'failed' && s.attempts < INDEXER_MAX_STUDY_ATTEMPTS)))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async replaceChapters(studyId: string, chapters: ChapterRow[]) {
    this.chapters.set(studyId, chapters);
  }
  async getAuthorListedAt(a: string) {
    return this.listed.get(a) ?? null;
  }
  async setAuthorListedAt(a: string, at: number) {
    this.listed.set(a, at);
  }
}
