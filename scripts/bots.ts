// Lets bots join a running server as phones – for trying out the TV and one real phone without a full table.
// Usage: npx tsx scripts/bots.ts <room code> [number of bots] [server url]
import { Link } from '../client/src/link.ts';
import { ServerClock } from '../shared/clock.ts';
import type { PlayerControl, PlayerAction, PlayerView } from '../shared/types.ts';

const [room, count = '4', url = 'http://localhost:3000'] = process.argv.slice(2);
if (!room) { console.error('Raumcode fehlt: npx tsx scripts/bots.ts ABCD'); process.exit(1); }

const r = (n: number) => Math.floor(Math.random() * n);

function answer(c: PlayerControl): PlayerAction | null {
  switch (c.ui) {
    case 'choice': return c.locked || c.selected != null ? null : { type: c.act === 'category' ? 'category' : 'choose', index: r(c.options.length) };
    case 'number': return c.submitted === null ? { type: 'number', value: r(1000) } : null;
    case 'text': return c.submitted === null ? { type: 'text', value: 'Bot' } : null;
    case 'wager': return c.submitted === null ? { type: 'wager', value: r(c.max + 1) } : null;
    case 'buzzer': return c.state === 'ready' ? { type: 'buzz', reaction: 400 + r(1200) } : null;
    case 'order': return c.submitted ? null : { type: 'order', order: [0, 1, 2, 3].sort(() => Math.random() - 0.5) };
    case 'board': {
      const free = c.cells.flatMap((col, ci) => col.flatMap((cell, row) => (cell.used ? [] : [{ col: ci, row }])));
      return free.length ? { type: 'cell', ...free[r(free.length)] } : null;
    }
    case 'hotseat': {
      const ok = c.options.flatMap((o, i) => (o.disabled ? [] : [i]));
      return c.busy || c.locked !== null ? null : { type: 'lock', index: ok[r(ok.length)] };
    }
    case 'smart10': {
      if (!c.myTurn) return null;
      const open = c.items.flatMap((it, i) => (it.open ? [] : [i]));
      const value = c.answerKind === 'bool' ? Math.random() < 0.5 : c.answerKind === 'choice' ? c.choices[r(c.choices.length)] : r(100);
      return { type: 'smart10', item: open[r(open.length)], answer: value };
    }
    case 'q1': return c.submitted ? (c.last && c.submitted.falseHint === null ? { type: 'falseHint', hint: 1 + r(3) } : null) : { type: 'q1', answer: r(4), falseHint: null };
    default: return null;
  }
}

for (let i = 0; i < Number(count); i++) {
  let timer: NodeJS.Timeout | null = null;
  let token: string | null = null;
  const link: Link<PlayerView> = new Link<PlayerView>({
    hello: () => (token ? { role: 'player', token } : (link.socket.emit('join', { name: `Bot ${i + 1}`, emoji: '🤖', room }), null)),
    connected: () => {},
    other: (event, m) => {
      if (event === 'joined') token = m.token;
      if (event === 'join-error') { console.error(m.message); process.exit(1); }
    },
    view: (v) => {
      if (timer) clearTimeout(timer);
      const a = v.control && !v.paused ? answer(v.control) : null;
      if (a) timer = setTimeout(() => void link.send('action', a), 1500 + r(3000));
    },
  }, new ServerClock(), url);
}
console.log(`${count} Bots spielen in Raum ${room} mit (${url}). Beenden mit Ctrl+C.`);
