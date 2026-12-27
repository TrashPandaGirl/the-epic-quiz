// Plays a whole short game against a running server: a TV, a host and four phones over real sockets,
// then checks that the game ended and was saved. Used by the GitHub test on Windows, Linux and the Mac.
// Usage: HOST_PIN=1234 DATA_DIR=<the server's data dir> npx tsx scripts/smoke.ts [server url]
import fs from 'node:fs';
import path from 'node:path';
import { io, type Socket } from 'socket.io-client';
import type { CommonView, PlayerControl, PlayerAction, PlayerView } from '../shared/types.ts';

const url = process.argv[2] ?? 'http://localhost:3000';
const pin = process.env.HOST_PIN;
const save = path.resolve(process.env.DATA_DIR ?? 'data', 'savegame.json');
if (!pin) { console.error('HOST_PIN fehlt'); process.exit(1); }

const fail = (why: string) => { console.error(`❌ ${why}`); process.exit(1); };
setTimeout(() => fail('Das Spiel ist nach 120 s nicht zu Ende.'), 120_000).unref();

const connect = () => new Promise<Socket>((resolve) => {
  const s = io(url, { transports: ['websocket'], auth: { confirmsViews: true } });
  s.on('connect', () => resolve(s));
  s.on('connect_error', (e) => fail(`Keine Verbindung zu ${url}: ${e.message}`));
});

function answer(c: PlayerControl): PlayerAction | null {
  switch (c.ui) {
    case 'choice': return c.locked || c.selected != null ? null : { type: c.act === 'category' ? 'category' : 'choose', index: 0 };
    case 'number': return c.submitted === null ? { type: 'number', value: 1900 } : null;
    case 'text': return c.submitted === null ? { type: 'text', value: 'Wien' } : null;
    case 'wager': return c.submitted === null ? { type: 'wager', value: c.min } : null;
    default: return null;
  }
}

const tv = await connect();
let view: CommonView | undefined;
tv.on('view', (v: CommonView, arrived: () => void) => { arrived(); view = v; });
tv.emit('hello', { role: 'tv' });
while (!view) await new Promise((r) => setTimeout(r, 50));
const room = view.roomCode;
console.log(`Raum ${room}, Adresse für die Handys: ${view.joinUrl}`);

for (let i = 0; i < 4; i++) {
  const s = await connect();
  s.emit('join', { name: `Test ${i + 1}`, emoji: '🦝', room });
  s.on('join-error', (m: { message: string }) => fail(m.message));
  s.on('view', (v: PlayerView, arrived: () => void) => {
    arrived();
    if (v.held) return; // comes again with its moment
    const a = v.control && !v.paused ? answer(v.control) : null;
    if (a) setTimeout(() => s.emit('action', a), 20);
  });
}

const host = await connect();
const authed = new Promise<void>((resolve) => host.on('auth', (a: { ok: boolean }) => (a.ok ? resolve() : fail('Quizmaster-PIN abgelehnt'))));
host.emit('hello', { role: 'host', pin });
await authed;
while (view.players.length < 4) await new Promise((r) => setTimeout(r, 50));
host.emit('host', { type: 'start', settings: { mode: 'blitz', length: 'short', shuffle: false, disabled: [], noHost: true } });

// The game moves on by itself without a host; "next" only skips the waiting.
const started = Date.now();
while (view.phase !== 'end') {
  await new Promise((r) => setTimeout(r, 250));
  if (view.phase !== 'lobby' && !view.deadline) host.emit('host', { type: 'next' });
}
console.log(`Spiel zu Ende nach ${((Date.now() - started) / 1000).toFixed(1)} s: ${view.players.map((p) => `${p.name} ${p.score}`).join(', ')}`);

if (!fs.existsSync(save)) fail(`Kein Spielstand gespeichert (${save}).`);
const saved = JSON.parse(fs.readFileSync(save, 'utf8')) as { state?: { phase: string; players: unknown[] } };
if (saved.state?.phase !== 'end' || saved.state.players.length !== 4) fail(`Spielstand falsch gespeichert: Phase ${saved.state?.phase}, ${saved.state?.players.length} Spieler`);
if (view.players.every((p) => p.score === 0)) fail('Niemand hat Punkte bekommen – die Antworten kamen nicht an.');
console.log('✅ Ganzes Spiel über echte Verbindungen gespielt und gespeichert.');
process.exit(0);
