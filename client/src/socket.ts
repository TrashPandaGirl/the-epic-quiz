import { useEffect, useRef, useState } from 'react';
import { ServerClock } from '../../shared/clock.ts';
import type { AnyView, FxEvent, HostAction, OwnReply, OwnRequest, PlayerAction } from '../../shared/types.ts';
import { Link } from './link.ts';

const clock = new ServerClock();
export const serverNow = () => Date.now() + clock.offset;

export const storage = {
  get(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, v: string | null) { try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* private mode */ } },
};

export interface Conn<V extends AnyView> {
  view: V | null;
  connected: boolean;
  /** Names of those whose devices the game is waiting for (TV and host). */
  waiting: string[];
  emit(event: string, msg: unknown): void;
  /** Resolves when the server has confirmed it: whether it counted. */
  act(a: PlayerAction): Promise<boolean>;
  host(a: HostAction): Promise<boolean>;
  /** Own questions of the panel. */
  own(r: OwnRequest): Promise<OwnReply>;
}

/** One connection per page. `hello` is re-sent on every (re)connect so phones that slept come straight back. */
export function useConn<V extends AnyView>(hello: () => Record<string, unknown> | null, handlers: Record<string, (msg: any) => void> = {}, onFx?: (e: FxEvent) => void): Conn<V> {
  const [view, setView] = useState<V | null>(null);
  const [connected, setConnected] = useState(false);
  const [waiting, setWaiting] = useState<string[]>([]);
  const ref = useRef({ hello, handlers, onFx });
  ref.current = { hello, handlers, onFx };
  const link = useRef<Link<V> | null>(null);

  useEffect(() => {
    const l = (link.current = new Link<V>({
      view: setView, connected: setConnected,
      hello: () => ref.current.hello(),
      fx: (e) => ref.current.onFx?.(e),
      other: (event, msg) => (event === 'waiting' ? setWaiting(msg) : ref.current.handlers[event]?.(msg)),
    }, clock));
    const wake = () => { if (document.visibilityState === 'visible') l.wake(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
      l.close();
    };
  }, []);

  return {
    view, connected, waiting: connected ? waiting : [],
    emit: (event, msg) => link.current?.socket.emit(event, msg),
    act: (a) => { if (a.type !== 'pick') navigator.vibrate?.(15); return link.current!.send('action', a); },
    host: (a) => link.current!.send('host', a),
    own: (r) => new Promise((resolve) => {
      link.current!.socket.timeout(6000).emit('own', r, (err: Error | null, reply: OwnReply) =>
        resolve(err ? { ok: false, problem: 'Keine Antwort vom Server. Bitte noch einmal versuchen.', questions: [] } : reply));
    }),
  };
}

/** Re-renders every `ms` while active – for countdowns. */
export function useTicker(active: boolean, ms = 200) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [active, ms]);
}
