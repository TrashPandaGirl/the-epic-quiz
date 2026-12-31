import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { RequestHandler } from 'express';

/**
 * Keeps at most one message on its way. Whatever changes meanwhile is sent as one fresh message afterwards,
 * so a phone with bad reception skips outdated screens instead of playing through all of them.
 */
export function latestOnly(send: (arrived: () => void) => void): () => void {
  let busy = false;
  let outdated = false;
  const push = () => {
    if (busy) { outdated = true; return; }
    busy = true;
    outdated = false;
    try {
      send(() => {
        busy = false;
        if (outdated) push();
      });
    } catch (err) { // one broken screen must not cut this device off from all later ones
      busy = false;
      console.error('⚠️  Bildschirm nicht gesendet:', err);
    }
  };
  return push;
}

/** Carries out every message once, however often it arrives, and remembers what came of it. */
export class Once {
  private results = new Map<string, boolean>();
  constructor(private readonly keep = 500) {}

  run(id: string, fn: () => boolean): boolean {
    const known = this.results.get(id);
    if (known !== undefined) return known;
    const result = fn();
    this.results.set(id, result);
    if (this.results.size > this.keep) this.results.delete(this.results.keys().next().value!);
    return result;
  }
}

/** Serves the built scripts and styles compressed: phones in weak Wi-Fi load a third of the data. */
export function gzipped(assetsDir: string): RequestHandler {
  const files = new Map(fs.readdirSync(assetsDir).filter((f) => /\.(js|css)$/.test(f))
    .map((f) => [`/${f}`, { type: path.extname(f), body: gzipSync(fs.readFileSync(path.join(assetsDir, f))) }]));
  return (req, res, next) => {
    const file = files.get(req.path);
    if (!file || !req.acceptsEncodings('gzip')) { next(); return; }
    res.set({ 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=31536000, immutable', Vary: 'Accept-Encoding' }).type(file.type).send(file.body);
  };
}
