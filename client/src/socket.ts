import { useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { AnyView, FxEvent, HostAction, PlayerAction } from '../../shared/types.ts';

let offset = 0; // server clock minus local clock
export const serverNow = () => Date.now() + offset;

export const storage = {
  get(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, v: string | null) { try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* private mode */ } },
};

export interface Conn<V extends AnyView> {
  view: V | null;
  connected: boolean;
  socket: Socket;
  act(a: PlayerAction): void;
  host(a: HostAction): void;
}

/** One socket per page. `hello` is re-sent on every (re)connect so phones that slept come straight back. */
export function useConn<V extends AnyView>(hello: () => Record<string, unknown> | null, handlers: Record<string, (msg: any) => void> = {}, onFx?: (e: FxEvent) => void): Conn<V> {
  const [view, setView] = useState<V | null>(null);
  const [connected, setConnected] = useState(false);
  const socket = useMemo(() => io({ transports: ['websocket', 'polling'] }), []);
  const ref = useRef({ hello, handlers, onFx });
  ref.current = { hello, handlers, onFx };

  useEffect(() => {
    const sayHello = () => { const h = ref.current.hello(); if (h) socket.emit('hello', h); };
    socket.on('connect', () => { setConnected(true); sayHello(); });
    socket.on('disconnect', () => setConnected(false));
    socket.on('view', (v: V) => { offset = v.serverNow - Date.now(); setView(v); });
    socket.on('lag', (answer: () => void) => answer()); // the server measures this phone's delay
    socket.on('fx', (e: FxEvent) => ref.current.onFx?.(e));
    for (const ev of ['auth', 'joined', 'need-join', 'join-error']) socket.on(ev, (m) => ref.current.handlers[ev]?.(m));
    return () => { socket.removeAllListeners(); socket.disconnect(); };
  }, [socket]);

  return {
    view, connected, socket,
    act: (a) => { socket.emit('action', a); navigator.vibrate?.(15); },
    host: (a) => socket.emit('host', a),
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
