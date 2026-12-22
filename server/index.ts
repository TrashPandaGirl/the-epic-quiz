import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { Server, type Socket } from 'socket.io';
import type { HostAction, PlayerAction } from '../shared/types.ts';
import { Game, type GameState } from './game.ts';
import { Catalog, loadCatalog } from './questions.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.resolve(ROOT, process.env.DATA_DIR ?? 'data');
const PORT = Number(process.env.PORT ?? 3000);
const DEV = process.argv.includes('--dev');
const QUESTIONS_DIR = path.resolve(ROOT, process.env.QUESTIONS_DIR ?? 'questions');
const OWN_DIR = path.resolve(ROOT, process.env.OWN_QUESTIONS_DIR ?? 'eigene-fragen');
const SAVE = path.join(DATA, 'savegame.json');
const FLAGGED = path.join(DATA, 'flagged.json');
const PIN_FILE = path.join(DATA, 'host-pin.txt');

fs.mkdirSync(DATA, { recursive: true });

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}

/** Every outside IPv4 address of this computer. Windows laptops often have virtual ones too (VPN, WSL, Docker, VirtualBox). */
const lanCandidates = Object.entries(os.networkInterfaces())
  .flatMap(([name, list]) => (list ?? []).map((i) => ({ name, ...i })))
  .filter((i) => i.family === 'IPv4' && !i.internal);

/** The address of the network that leads to the router: the one the phones in the same Wi-Fi can reach.
 *  Connecting a UDP socket only asks the system for its route; it sends nothing. */
function routedAddress(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (a?: string) => { try { s.close(); } catch { /* already closed */ } resolve(a); };
    s.on('error', () => done());
    s.connect(53, '1.1.1.1', () => {
      const a = s.address().address;
      done(lanCandidates.some((c) => c.address === a) ? a : undefined);
    });
  });
}

async function lanAddress(): Promise<string> {
  if (process.env.PUBLIC_HOST) return process.env.PUBLIC_HOST;
  return (await routedAddress()) ?? (lanCandidates.find((i) => i.name === 'en0') ?? lanCandidates[0])?.address ?? 'localhost';
}

// ---------- state ----------
const { questions, categories, warnings } = loadCatalog(OWN_DIR, { own: true, into: loadCatalog(QUESTIONS_DIR) });
for (const w of warnings) console.warn('⚠️ ', w);
const saved = readJson<{ state?: GameState; used?: string[] }>(SAVE, {});
const catalog = new Catalog(questions, categories, new Set(saved.used ?? []), new Set(readJson<string[]>(FLAGGED, [])));

let pin = process.env.HOST_PIN ?? (fs.existsSync(PIN_FILE) ? fs.readFileSync(PIN_FILE, 'utf8').trim() : '');
if (!/^\d{4,8}$/.test(pin)) { pin = String(randomInt(1000, 10000)); fs.writeFileSync(PIN_FILE, pin); }

const io = new Server({ cors: { origin: false } });
const game = new Game({ catalog, fx: (sound) => io.to('tv').emit('fx', { sound }) }, saved.state);

const host = await lanAddress();
const baseUrl = `http://${host}:${PORT}`;
let qrFor = '';
let qr = '';
async function joinInfo() {
  const joinUrl = `${baseUrl}/play?room=${game.state.roomCode}`;
  if (qrFor !== joinUrl) { qr = await QRCode.toDataURL(joinUrl, { margin: 1, width: 480, color: { dark: '#0b0b2b', light: '#ffffff' } }); qrFor = joinUrl; }
  return { joinUrl, qr };
}

let saveFailed = false;
/** Saving must never stop the game: on Windows a virus scanner can hold the file for a moment. */
function persist() {
  const data = JSON.stringify({ state: game.state, used: [...catalog.used] });
  try {
    fs.writeFileSync(SAVE + '.tmp', data);
    try { fs.renameSync(SAVE + '.tmp', SAVE); } catch { fs.writeFileSync(SAVE, data); }
    fs.writeFileSync(FLAGGED, JSON.stringify([...catalog.flagged], null, 1));
    if (saveFailed) console.log('✅  Spielstand wird wieder gespeichert.');
    saveFailed = false;
  } catch (err) {
    if (!saveFailed) console.error('⚠️  Spielstand konnte nicht gespeichert werden, das Spiel läuft weiter:', err);
    saveFailed = true;
  }
}

// ---------- realtime ----------
type Who = { role: 'tv' } | { role: 'host' } | { role: 'player'; pid: string } | { role: 'none' };
const who = (s: Socket): Who => (s.data.who as Who) ?? { role: 'none' };

let timer: NodeJS.Timeout | null = null;
function arm() {
  if (timer) clearTimeout(timer);
  timer = null;
  const d = game.deadline();
  if (d === null) return;
  timer = setTimeout(() => { game.tick(); changed(); }, Math.max(0, d - Date.now()) + 5);
}

async function broadcast() {
  const { joinUrl, qr } = await joinInfo();
  const tv = game.tvView(joinUrl, qr);
  const hostView = game.hostView(joinUrl);
  for (const s of io.sockets.sockets.values()) {
    const w = who(s);
    if (w.role === 'tv') s.emit('view', tv);
    else if (w.role === 'host') s.emit('view', hostView);
    else if (w.role === 'player') s.emit('view', game.playerView(w.pid));
  }
}

function refreshConnected() {
  game.connected = new Set([...io.sockets.sockets.values()].map(who).flatMap((w) => (w.role === 'player' ? [w.pid] : [])));
}

function changed() {
  refreshConnected();
  persist();
  arm();
  void broadcast();
}

/** One bad message from a phone must never take the whole game down. */
function safe<A extends unknown[]>(label: string, fn: (...args: A) => void) {
  return (...args: A) => {
    try { fn(...args); } catch (err) { console.error(`⚠️  ${label}:`, err); }
  };
}

// Host PIN brute-force guard: after 5 wrong tries an address waits 30 s.
const PIN_TRIES = 5;
const PIN_LOCK_MS = 30_000;
const pinFails = new Map<string, { n: number; until: number }>();
function pinLocked(ip: string): boolean {
  const f = pinFails.get(ip);
  return !!f && f.n >= PIN_TRIES && Date.now() < f.until;
}
function pinFailed(ip: string) {
  const f = pinFails.get(ip);
  const n = f && Date.now() < f.until ? f.n + 1 : 1; // window = 30 s since the last miss
  pinFails.set(ip, { n, until: Date.now() + PIN_LOCK_MS });
}

io.on('connection', (socket) => {
  const ip = socket.handshake.address;
  socket.on('hello', safe('hello', (msg: { role: string; token?: string; pin?: string }) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.role === 'tv') { socket.data.who = { role: 'tv' }; socket.join('tv'); }
    else if (msg.role === 'host') {
      if (pinLocked(ip)) { socket.emit('auth', { ok: false, locked: true }); return; }
      if (String(msg.pin ?? '') !== pin) { pinFailed(ip); socket.emit('auth', { ok: false }); return; }
      pinFails.delete(ip);
      socket.data.who = { role: 'host' };
      socket.emit('auth', { ok: true });
    } else if (msg.role === 'player') {
      const p = msg.token ? game.byToken(msg.token) : undefined;
      if (!p) { socket.emit('need-join', { roomCode: game.state.roomCode }); return; }
      socket.data.who = { role: 'player', pid: p.id };
      socket.emit('joined', { token: p.token });
    }
    changed();
  }));

  socket.on('join', safe('join', (msg: { name: string; emoji: string; room: string }) => {
    if (!msg || typeof msg !== 'object') return;
    if (String(msg.room ?? '').trim().toUpperCase() !== game.state.roomCode) { socket.emit('join-error', { message: 'Falscher Raumcode – schau auf den Fernseher.' }); return; }
    const p = game.join(String(msg.name ?? ''), String(msg.emoji ?? ''));
    socket.data.who = { role: 'player', pid: p.id };
    socket.emit('joined', { token: p.token });
    changed();
  }));

  socket.on('action', safe('action', (a: PlayerAction) => {
    const w = who(socket);
    if (w.role !== 'player' || !a || typeof a !== 'object') return;
    game.playerAction(w.pid, a);
    changed();
  }));

  socket.on('host', safe('host', (a: HostAction) => {
    if (who(socket).role !== 'host' || !a || typeof a !== 'object') return;
    game.hostAction(a);
    if (a.type === 'kick') {
      for (const s of io.sockets.sockets.values()) {
        const w = who(s);
        if (w.role === 'player' && w.pid === a.pid) { s.data.who = { role: 'none' }; s.emit('need-join', { roomCode: game.state.roomCode }); }
      }
    }
    changed();
  }));

  socket.on('disconnect', safe('disconnect', () => changed()));
});

// ---------- http ----------
const app = express();
const server = http.createServer(app);
io.attach(server);

if (DEV) {
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: path.join(ROOT, 'vite.config.ts'), server: { middlewareMode: true, hmr: { server } }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) { console.error('dist/ fehlt – bitte `npm start` (baut automatisch) oder `npm run build` ausführen.'); process.exit(1); }
  app.use(express.static(dist));
  app.get(['/', '/tv', '/host', '/play'], (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.error(`\n⚠️  Port ${PORT} ist schon belegt – läuft das Quiz noch in einem anderen Terminal-Fenster?`);
  console.error('   Dort mit Ctrl+C beenden und hier nochmal `npm start`.');
  console.error(`   Oder auf einem anderen Port starten: PORT=${PORT + 1} npm start (Windows PowerShell: $env:PORT=${PORT + 1}; npm start)\n`);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  const s = catalog.stats();
  console.log(`\n🎉  The Epic Quiz läuft!\n`);
  console.log(`   📺  Fernseher:   ${baseUrl}/tv`);
  console.log(`   🎙️   Quizmaster:  ${baseUrl}/host   (PIN: ${pin})`);
  console.log(`   📱  Spieler:     QR-Code am Fernseher scannen (Raumcode ${game.state.roomCode})\n`);
  const others = lanCandidates.map((c) => c.address).filter((a) => a !== host);
  if (others.length && !process.env.PUBLIC_HOST) console.log(`   Handys kommen nicht rein? Dieser Computer hat auch ${others.join(', ')}. Siehe README, „Falsche Adresse“.\n`);
  console.log(`   Fragen: ${questions.length} in ${s.categories} Kategorien (${Object.entries(s.questions).map(([t, n]) => `${t} ${n}`).join(', ')})`);
  if (s.own.total) console.log(`   Davon eigene Fragen: ${s.own.total} (aus ${path.basename(OWN_DIR)}/)`);
  if (saved.state) console.log(`   Spielstand wiederhergestellt (${game.state.players.length} Spieler, Phase: ${game.state.phase}).`);
  console.log('');
  arm();
});
