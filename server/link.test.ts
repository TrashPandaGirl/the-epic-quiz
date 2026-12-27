import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { afterEach, describe, expect, it } from 'vitest';
import { Link } from '../client/src/link.ts';
import { ServerClock } from '../shared/clock.ts';
import type { PlayerView } from '../shared/types.ts';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));
const until = async (ok: () => boolean) => { while (!ok()) await new Promise((r) => setTimeout(r, 10)); };
const port = (s: net.Server) => (s.address() as AddressInfo).port;

/** A tiny quiz server behind a line that can be cut or go silent. */
async function setup() {
  const web = http.createServer();
  const io = new Server(web);
  const got: { id: string; again: boolean }[] = [];
  const pages: string[] = [];
  const line = { silence: () => {}, cut: () => {}, noWebSocket: false }; // act on the present connection only
  io.on('connection', (s) => {
    pages.push(s.handshake.auth.page);
    s.on('hello', () => s.emit('joined', { token: 't' }));
    s.on('clock', (answer: (n: number) => void) => answer(Date.now()));
    s.on('action', (m: { id: string; again: boolean }, answer: (ok: boolean) => void) => { got.push(m); answer(true); });
  });
  await new Promise<void>((r) => web.listen(0, r));
  const proxy = net.createServer((a) => {
    const b = net.connect(port(web), '127.0.0.1');
    let silent = false;
    line.silence = () => { silent = true; };
    line.cut = () => { a.destroy(); b.destroy(); };
    for (const [from, to] of [[a, b], [b, a]]) { from.on('data', (d) => { if (line.noWebSocket && /upgrade: websocket/i.test(d.toString('latin1'))) silent = true; if (!silent) to.write(d); }); from.on('error', () => {}); from.on('close', () => to.destroy()); }
  });
  await new Promise<void>((r) => proxy.listen(0, r));
  let joined = 0;
  const link = new Link<PlayerView>({ hello: () => ({ role: 'player' }), view: () => {}, connected: () => {}, other: (e) => { if (e === 'joined') joined++; } }, new ServerClock(), `http://127.0.0.1:${port(proxy)}`);
  cleanup.push(() => link.close(), () => { void io.close(); }, () => proxy.close());
  await until(() => joined === 1);
  return { link, line, got, pages };
}

describe('phone connection', () => {
  it('a tap survives a broken connection', async () => {
    const { link, line, got, pages } = await setup();
    line.silence();
    const answer = link.send('action', { type: 'choose', index: 1 });
    setTimeout(line.cut, 50);
    expect(await answer).toBe(true);
    expect(got).toHaveLength(1);
    expect(got[0].again).toBe(true);
    expect(new Set(pages).size).toBe(1); // the server can tell that it is the same page
  });

  it('after a broken connection only the latest pick is repeated', async () => {
    const { link, line, got } = await setup();
    line.silence();
    const pick = (index: number) => link.send('action', { type: 'pick', action: { type: 'choose', index } });
    const first = pick(1);
    const second = pick(2);
    setTimeout(line.cut, 50);
    expect(await Promise.all([first, second])).toEqual([false, true]);
    expect(got.map((m: any) => m.action.action.index)).toEqual([2]);
  });

  it('an open tap uncovers a connection that died silently', async () => {
    const { link, line, got } = await setup();
    line.silence();
    const since = Date.now();
    expect(await link.send('action', { type: 'choose', index: 1 })).toBe(true);
    expect(got).toHaveLength(1);
    expect(Date.now() - since).toBeLessThan(5000);
  }, 10_000);

  it('a network that swallows WebSockets is played on plain requests', async () => {
    const { link, line, got } = await setup();
    line.noWebSocket = true;
    link.socket.disconnect().connect();
    expect(await link.send('action', { type: 'choose', index: 1 })).toBe(true);
    expect(got).toHaveLength(1);
    expect(link.socket.io.engine.transport.name).toBe('polling');
  }, 10_000);
});
