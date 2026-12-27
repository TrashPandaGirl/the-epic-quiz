import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { Server, type Socket } from 'socket.io';
import type { FxEvent, HostAction, JoinRequest, OwnReply, OwnRequest, PlayerAction, Sent } from '../shared/types.ts';
import { Once, gzipped, latestOnly } from './delivery.ts';
import { Game, type GameState } from './game.ts';
import type { FinishedGame } from './history.ts';
import { clientAddress, parsePublicUrl } from './online.ts';
import { PanelQuestions } from './ownQuestions.ts';
import { Catalog, loadCatalog } from './questions.ts';
import { SCORING } from './scoring.ts';
import { GONE_MS, LEFT_MS, Presence } from './presence.ts';
import { SAMPLES, type Sample, leadMs, slowest, tripMs, weak } from './signal.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.resolve(ROOT, process.env.DATA_DIR ?? 'data');
const PORT = Number(process.env.PORT ?? 3000);
const DEV = process.argv.includes('--dev');
const QUESTIONS_DIR = path.resolve(ROOT, process.env.QUESTIONS_DIR ?? 'questions');
const OWN_DIR = path.resolve(ROOT, process.env.OWN_QUESTIONS_DIR ?? 'eigene-fragen');
const SAVE = path.join(DATA, 'savegame.json');
const FLAGGED = path.join(DATA, 'flagged.json');
const GAMES = path.join(DATA, 'games.json');
/** Set when a tunnel makes the quiz reachable from the internet. */
const PUBLIC_URL = process.env.PUBLIC_URL ? parsePublicUrl(process.env.PUBLIC_URL) : null;
if (process.env.PUBLIC_URL && !PUBLIC_URL) {
  console.error(`⚠️  PUBLIC_URL ist keine Web-Adresse: „${process.env.PUBLIC_URL}“. Richtig wäre z. B. https://abc.trycloudflare.com`);
  process.exit(1);
}
// The whole internet can try to guess the PIN then, so it gets its own, longer one.
const PIN_LENGTH = PUBLIC_URL ? 8 : 4;
const PIN_FILE = path.join(DATA, PUBLIC_URL ? 'host-pin-online.txt' : 'host-pin.txt');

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
const loadAll = () => loadCatalog(OWN_DIR, { own: true, into: loadCatalog(QUESTIONS_DIR) });
const { questions, categories, warnings } = loadAll();
const panelQuestions = new PanelQuestions(OWN_DIR);
for (const w of warnings) console.warn('⚠️ ', w);
const saved = readJson<{ state?: GameState; used?: string[] }>(SAVE, {});
const catalog = new Catalog(questions, categories, new Set(saved.used ?? []), new Set(readJson<string[]>(FLAGGED, [])));

/** The tally of all evenings. A damaged file is put aside, not written over. */
function loadGames(): FinishedGame[] {
  if (!fs.existsSync(GAMES)) return [];
  const games = readJson<FinishedGame[] | null>(GAMES, null);
  if (Array.isArray(games)) return games;
  fs.renameSync(GAMES, `${GAMES}.kaputt`);
  console.warn('⚠️  data/games.json ist beschädigt und heißt jetzt games.json.kaputt. Die Siege zählen neu.');
  return [];
}
const games = loadGames();
let gamesSaved = JSON.stringify(games);

let pin = process.env.HOST_PIN ?? (fs.existsSync(PIN_FILE) ? fs.readFileSync(PIN_FILE, 'utf8').trim() : '');
if (!/^\d{4,8}$/.test(pin)) { pin = String(randomInt(10 ** (PIN_LENGTH - 1), 10 ** PIN_LENGTH)); fs.writeFileSync(PIN_FILE, pin); }

const io = new Server({
  cors: { origin: false },
  // Pages notice a dead connection by themselves (client/src/link.ts), sooner on quick lines than on slow ones. This only
  // clears away what is left, so it can be patient: a very slow phone must not be thrown out again and again.
  pingInterval: 3000, pingTimeout: 8000,
  perMessageDeflate: { threshold: 1024 }, // the TV's screens; what phones get is small anyway
});
const sounds: FxEvent['sound'][] = []; // go out together with the screen they belong to
const game = new Game({ catalog, games, fx: (sound) => sounds.push(sound) }, saved.state);
game.waits = true;
const presence = new Presence(game.now());
game.reachable = (pid) => presence.quietFor(pid, game.now()) < LEFT_MS;

const host = await lanAddress();
const baseUrl = `http://${host}:${PORT}`;
let qrFor = '';
let qr = '';
async function joinInfo() {
  const joinUrl = `${PUBLIC_URL ?? baseUrl}/play?room=${game.state.roomCode}`;
  if (qrFor !== joinUrl) { qr = await QRCode.toDataURL(joinUrl, { margin: 1, width: 480, color: { dark: '#0b0b2b', light: '#ffffff' } }); qrFor = joinUrl; }
  return { joinUrl, qr };
}

/** Never leaves half a file behind, whatever happens in between. */
function writeSafely(file: string, data: string) {
  fs.writeFileSync(file + '.tmp', data);
  try { fs.renameSync(file + '.tmp', file); } catch { fs.writeFileSync(file, data); }
}

let saveFailed = false;
/** Saving must never stop the game: on Windows a virus scanner can hold the file for a moment. */
function persist() {
  const data = JSON.stringify({ state: game.state, used: [...catalog.used] });
  try {
    writeSafely(SAVE, data);
    fs.writeFileSync(FLAGGED, JSON.stringify([...catalog.flagged], null, 1));
    const finished = JSON.stringify(games);
    if (finished !== gamesSaved) { writeSafely(GAMES, finished); gamesSaved = finished; }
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
  timer = setTimeout(() => {
    game.tick();
    const out = new Set(game.awaited()); // their answer arrives after everything they sent before
    for (const s of out.size ? io.sockets.sockets.values() : []) { const w = who(s); if (w.role === 'player' && out.has(w.pid)) measureLag(s); }
    changed();
  }, Math.max(0, d - Date.now()) + 5);
}

/** After this long without confirmation a newer screen is sent anyway. */
const VIEW_TIMEOUT_MS = 3000;
let join = { joinUrl: '', qr: '' };

function viewFor(s: Socket) {
  const w = who(s);
  if (w.role === 'tv') return game.tvView(join.joinUrl, join.qr);
  if (w.role === 'host') return game.hostView(join.joinUrl, join.qr);
  return w.role === 'player' ? game.playerView(w.pid) : null;
}

/** Pages opened before an update neither confirm screens nor wait for them. */
const confirms = (s: Socket) => s.handshake.auth.confirmsViews === true;
/** How the game knows a device: players by their id, TVs by their page. */
const deviceKey = (s: Socket) => { const w = who(s); return w.role === 'player' ? w.pid : `tv:${s.handshake.auth.page ?? s.id}`; };

/** Sends this device its current screen, if that differs from what it already has. */
function viewSender(s: Socket): () => void {
  let has = '';
  return latestOnly((arrived) => {
    const view = s.connected ? viewFor(s) : null;
    const content = view && JSON.stringify({ ...view, serverNow: 0 });
    if (!view || content === has) { arrived(); return; }
    has = content!;
    if (!confirms(s)) { s.emit('view', view); arrived(); return; }
    let waiting = true;
    const goOn = () => { if (waiting) { waiting = false; clearTimeout(late); arrived(); } };
    const late = setTimeout(goOn, VIEW_TIMEOUT_MS);
    s.emit('view', view, safe('confirmation', () => {
      if (who(s).role !== 'host' && game.arrived(deviceKey(s), view.screen)) changed();
      goOn();
    }));
  });
}

async function broadcast() {
  join = await joinInfo();
  for (const s of io.sockets.sockets.values()) (s.data.sendView as (() => void) | undefined)?.();
}

const samples = (s: Socket): Sample[] => s.data.lag ?? [];

function refreshConnected() {
  const phones = [...io.sockets.sockets.values()].flatMap((s) => { const w = who(s); return w.role === 'player' ? [{ pid: w.pid, weak: weak(samples(s)) }] : []; });
  game.connected = new Set(phones.map((p) => p.pid));
  game.tvs = new Set([...io.sockets.sockets.values()].filter((s) => who(s).role === 'tv' && confirms(s)).map(deviceKey));
  game.weak = new Set(phones.filter((p) => p.weak).map((p) => p.pid));
}

let nameTimer: NodeJS.Timeout | null = null;
let named: string[] = [];
/** Tells the room whom the game is waiting for, once that takes noticeably long. */
function nameMissing() {
  if (nameTimer) clearTimeout(nameTimer);
  nameTimer = null;
  const { gate, pausedAt } = game.state;
  const due = gate && pausedAt === null ? gate.planned + SCORING.ready.namesAfterMs - Date.now() : null;
  if (due !== null && due > 0) nameTimer = setTimeout(nameMissing, due);
  const names = due !== null && due <= 0 ? game.waitingFor() : [];
  if (names.join() === named.join()) return;
  named = names;
  io.to(['tv', 'host']).emit('waiting', names);
}

function changed() {
  refreshConnected();
  persist();
  arm();
  void broadcast();
  nameMissing();
  if (game.state.gate) return; // sounds wait for their screen
  for (const sound of sounds.splice(0)) io.to('tv').emit('fx', { sound, at: game.state.showAt ?? 0 } satisfies FxEvent);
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

// ---------- delay of every phone ----------
const LAG_EVERY_MS = 3000;
/** Asks the device for a sign of life and works out what its delay means for the game. */
function measureLag(socket: Socket) {
  const w = who(socket);
  if (w.role !== 'player' && w.role !== 'tv') return;
  const sent = game.now();
  socket.data.unanswered ??= sent;
  socket.timeout(LAG_EVERY_MS).emit('lag', (err: Error | null) => {
    if (!socket.connected) return;
    if (!err) socket.data.unanswered = undefined;
    const wasWeak = weak(samples(socket));
    socket.data.lag = [...samples(socket), err ? null : game.now() - sent].slice(-SAMPLES); // no answer: asleep or stuck
    const devices = [...io.sockets.sockets.values()].map(samples);
    game.lead = leadMs(devices);
    game.trip = tripMs(devices);
    if (w.role !== 'player') return;
    game.lag.set(w.pid, slowest(samples(socket)));
    // Socket.IO hands over answers at once but messages a little later: let a tap that came just before this go first.
    if (!err) setImmediate(() => {
      const out = game.awaited().includes(w.pid);
      game.cleared.set(w.pid, sent);
      if (out) arm(); // perhaps the last one
    });
    if (weak(samples(socket)) !== wasWeak) changed(); // the TV says whose phone it is
  });
}
// ---------- actions that survive a broken connection ----------
const RECONNECT_MS = 3000; // this long after coming back, messages may stem from before
const done = new Once();

/** How long the phone was cut off before the message that just arrived. The server only believes what it saw itself. */
function outage(socket: Socket): number {
  const now = game.now();
  const back = socket.data.back as { at: number; goneSince: number } | undefined;
  return Math.round(Math.max(
    socket.data.unanswered === undefined ? 0 : game.runningSince(socket.data.unanswered),
    back && now - back.at < RECONNECT_MS ? game.runningSince(back.goneSince) : 0,
  ));
}

/** Pages opened before an update send the bare action. */
function unpack<A extends { type: string }>(msg: unknown): Sent<A> | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Partial<Sent<A>>;
  if ('type' in msg) return { id: '', action: msg as A };
  return typeof m.id === 'string' && m.id && m.action && typeof m.action === 'object' ? (m as Sent<A>) : null;
}

/** Runs it once and always answers, so the phone can stop repeating. */
function carryOut(id: string, answer: unknown, run: () => boolean) {
  let counted = false;
  try { counted = id ? done.run(id, run) : run(); } finally { if (typeof answer === 'function') answer(counted); }
}

// ---------- all phones gone ----------
setInterval(safe('presence', () => {
  const news = presence.check(game.state.players.map((p) => p.id), !!game.state.noPhones, game.now());
  if (news === 'gone' ? game.phonesGone() : news === 'back' && game.phonesBack()) changed();
}), 500);

setInterval(() => { for (const s of io.sockets.sockets.values()) measureLag(s); }, LAG_EVERY_MS).unref();

/** This player's other devices are out: kicked, or somebody plays on with a new phone. */
function unseat(pid: string, except?: Socket) {
  for (const s of io.sockets.sockets.values()) {
    const w = who(s);
    if (s !== except && w.role === 'player' && w.pid === pid) { s.data.who = { role: 'none' }; s.emit('need-join', { roomCode: game.state.roomCode }); }
  }
}

io.on('connection', (socket) => {
  // The same page came back on a new connection: the old one is dead, even if nobody has noticed yet.
  const page = socket.handshake.auth.page;
  if (typeof page === 'string') for (const s of io.sockets.sockets.values()) if (s !== socket && s.handshake.auth.page === page) s.disconnect(true);
  socket.conn.on('packet', () => { const w = who(socket); if (w.role === 'player') presence.hear(w.pid, game.now()); });
  socket.data.sendView = viewSender(socket);
  const ip = clientAddress(socket.handshake.address, socket.handshake.headers['x-forwarded-for']);
  socket.on('clock', safe('clock', (answer: unknown) => { if (typeof answer === 'function') answer(game.now()); }));

  socket.on('hello', safe('hello', (msg: { role: string; token?: string; pin?: string }) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.role === 'tv') { socket.data.who = { role: 'tv' }; socket.join('tv'); socket.emit('waiting', named); measureLag(socket); }
    else if (msg.role === 'host') {
      if (pinLocked(ip)) { socket.emit('auth', { ok: false, locked: true }); return; }
      if (String(msg.pin ?? '') !== pin) { pinFailed(ip); socket.emit('auth', { ok: false }); return; }
      pinFails.delete(ip);
      socket.data.who = { role: 'host' };
      socket.join('host');
      socket.emit('waiting', named); // whatever the page showed before it was cut off
      socket.emit('auth', { ok: true });
    } else if (msg.role === 'player') {
      const p = msg.token ? game.byToken(msg.token) : undefined;
      if (!p && who(socket).role === 'player') return; // joined a moment ago, on this very connection
      if (!p) { socket.emit('need-join', { roomCode: game.state.roomCode }); return; }
      socket.data.who = { role: 'player', pid: p.id };
      const goneSince = presence.lastHeard(p.id);
      if (goneSince !== undefined) socket.data.back = { at: game.now(), goneSince };
      presence.hear(p.id, game.now());
      if (!confirms(socket)) game.absent.add(p.id);
      socket.emit('joined', { token: p.token });
      measureLag(socket);
    }
    changed();
  }));

  socket.on('join', safe('join', (msg: JoinRequest) => {
    if (!msg || typeof msg !== 'object') return;
    if (String(msg.room ?? '').trim().toUpperCase() !== game.state.roomCode) { socket.emit('join-error', { message: 'Falscher Raumcode – schau auf den Fernseher.' }); return; }
    const name = String(msg.name ?? '');
    const key = typeof msg.key === 'string' && /^[0-9a-f]{24}$/.test(msg.key) ? msg.key : undefined;
    // Joined already, only the answer got lost? Then there is nothing to ask.
    const same = key && game.byToken(key) ? undefined : game.named(name);
    const away = !!same && (!game.connected.has(same.id) || presence.quietFor(same.id, game.now()) >= GONE_MS);
    if (same && away && msg.claim === 'ask') { socket.emit('join-taken', { name: same.name }); return; }
    if (same && !away && msg.claim === 'yes') { socket.emit('join-error', { message: `${same.name} ist schon wieder im Spiel.` }); return; }
    const p = same && msg.claim === 'yes' ? game.takeOver(same, key) : game.join(name, String(msg.emoji ?? ''), key);
    unseat(p.id, socket);
    socket.data.who = { role: 'player', pid: p.id };
    presence.hear(p.id, game.now());
    if (!confirms(socket)) game.absent.add(p.id);
    socket.emit('joined', { token: p.token });
    measureLag(socket);
    changed();
  }));

  socket.on('action', safe('action', (raw: unknown, answer: unknown) => {
    const w = who(socket);
    const msg = unpack<PlayerAction>(raw);
    if (w.role !== 'player' || !msg) return;
    carryOut(msg.id && `${w.pid}:${msg.id}`, answer, () => {
      game.outage.set(w.pid, outage(socket));
      const halted = game.state.noPhones; // a tap also ends the wait for the phones
      const counted = game.playerAction(w.pid, msg.action, msg.ticket);
      if ((counted && msg.action.type !== 'pick') || halted) changed(); // a pick changes nobody's screen
      return counted;
    });
  }));

  socket.on('host', safe('host', (raw: unknown, answer: unknown) => {
    const msg = unpack<HostAction>(raw);
    if (who(socket).role !== 'host' || !msg) return;
    carryOut(msg.id && `host:${msg.id}`, answer, () => {
      if (msg.again && !game.stillFits(msg.ticket)) return false;
      const a = msg.action;
      game.hostAction(a);
      if (a.type === 'kick') unseat(a.pid);
      changed();
      return true;
    });
  }));

  socket.on('own', safe('own', (msg: OwnRequest, answer: unknown) => {
    if (who(socket).role !== 'host' || !msg || typeof msg !== 'object' || typeof answer !== 'function') return;
    let problem: string | undefined;
    let list: OwnReply['questions'] = [];
    try {
      if (game.state.phase !== 'lobby') throw new Error('Das geht nur in der Lobby.');
      if (msg.op === 'save') panelQuestions.save(msg.question, typeof msg.replace === 'string' ? msg.replace : undefined);
      else if (msg.op === 'remove') panelQuestions.remove(String(msg.id));
      if (msg.op !== 'list') { catalog.replace(loadAll()); changed(); }
    } catch (err) { problem = (err as Error).message; }
    try { list = panelQuestions.list(); } catch (err) { problem ??= (err as Error).message; }
    answer({ ok: !problem, problem, questions: list } satisfies OwnReply);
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
  app.use('/assets', gzipped(path.join(dist, 'assets')), express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' })); // names change with the content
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
  if (PUBLIC_URL) {
    console.log(`   🌍  Online:      ${PUBLIC_URL}/play zum Mitspielen, ${PUBLIC_URL}/tv als Fernseher für alle, die woanders sitzen`);
    console.log('       Wer die Adresse kennt, kommt aufs Quiz. Nach dem Abend den Tunnel beenden.');
    if (pin.length < PIN_LENGTH) console.log(`   ⚠️  Die HOST_PIN ist kurz. Online besser ${PIN_LENGTH} Ziffern nehmen oder HOST_PIN weglassen.`);
    console.log('');
  }
  const others = lanCandidates.map((c) => c.address).filter((a) => a !== host);
  if (others.length && !process.env.PUBLIC_HOST && !PUBLIC_URL) console.log(`   Handys kommen nicht rein? Dieser Computer hat auch ${others.join(', ')}. Siehe README, „Falsche Adresse“.\n`);
  console.log(`   Fragen: ${questions.length} in ${s.categories} Kategorien (${Object.entries(s.questions).map(([t, n]) => `${t} ${n}`).join(', ')})`);
  if (s.own.total) console.log(`   Davon eigene Fragen: ${s.own.total} (aus ${path.basename(OWN_DIR)}/)`);
  if (saved.state) console.log(`   Spielstand wiederhergestellt (${game.state.players.length} Spieler, Phase: ${game.state.phase}).`);
  console.log('');
  arm();
});
