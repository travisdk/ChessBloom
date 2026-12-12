import { copyFileSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UciTransport } from '../../src/core/engine';

/**
 * The real Stockfish (WebAssembly) running inside Node, for integration tests.
 * The package is an ES module project, so the engine file is copied next to its .wasm under a .cjs name.
 */
export function realStockfishTransport(): UciTransport {
  const dir = mkdtempSync(join(tmpdir(), 'chessbloom-sf-'));
  const src = join(process.cwd(), 'public/stockfish');
  copyFileSync(join(src, 'stockfish-19-lite-single.js'), join(dir, 'sf.cjs'));
  copyFileSync(join(src, 'stockfish-19-lite-single.wasm'), join(dir, 'sf.wasm'));
  const sf = createRequire(import.meta.url)(join(dir, 'sf.cjs'))() as {
    listener: (line: string) => void;
    processCommand: (c: string) => void;
    terminate: () => void;
  };
  return {
    send: (c) => sf.processCommand(c),
    onLine: (h) => void (sf.listener = h),
    close: () => {
      try {
        sf.terminate();
      } catch {
        /* already stopped */
      }
    },
  };
}

/** A transport that replays scripted engine output, for parsing and flow tests. */
export class ScriptedTransport implements UciTransport {
  sent: string[] = [];
  private handler: (line: string) => void = () => undefined;
  private errorHandler: (m: string) => void = () => undefined;
  constructor(private readonly respond: (cmd: string, emit: (line: string) => void) => void) {}
  send(c: string) {
    this.sent.push(c);
    this.respond(c, (l) => queueMicrotask(() => this.handler(l)));
  }
  onLine(h: (line: string) => void) {
    this.handler = h;
  }
  onError(h: (m: string) => void) {
    this.errorHandler = h;
  }
  fail(message: string) {
    this.errorHandler(message);
  }
  close() {}
}
