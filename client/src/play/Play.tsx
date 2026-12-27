import { useEffect, useRef, useState } from 'react';
import type { JoinRequest, PlayerView, Turn } from '../../../shared/types.ts';
import { ceremonyStep, placeGroups } from '../../../shared/ceremony.ts';
import { newId } from '../link.ts';
import { play, unlockAudio } from '../sound.ts';
import { serverNow, storage, useConn, useTicker } from '../socket.ts';
import { Avatar, type PhoneLook, fmt, usePhoneLook, useRoundAccent } from '../ui/bits.tsx';
import { Control, buzzerState, controlKey } from './controls.tsx';

const EMOJIS = [
  '🦝', '🦊', '🐼', '🐸', '🦄', '🐙', '🦁', '🐧', '🐝', '🦖', '🐨', '🐯',
  '🦉', '🐻', '🐷', '🐵', '🐮', '🐔', '🐺', '🦥', '🦦', '🦔', '🐢', '🦈',
  '🦩', '🐌', '🐊', '🦋', '🍕', '🥨', '🍩', '🥑', '🌶️', '🍉', '🍺', '☕',
  '🌵', '🍀', '🌈', '🔥', '⚡', '🚀', '👾', '🤖', '👻', '🎸', '🎩', '👑',
  '💎', '🧠', '🪩', '🎲', '⚽', '🏔️',
];
const TOKEN = 'eq-token';

function Join({ room, error, joining, onJoin }: { room: string; error: string; joining: boolean; onJoin: (name: string, emoji: string, room: string) => void }) {
  const [name, setName] = useState(storage.get('eq-name') ?? '');
  const [emoji, setEmoji] = useState(storage.get('eq-emoji') ?? EMOJIS[Math.floor(Math.random() * EMOJIS.length)]);
  const [code, setCode] = useState(room);
  const ok = name.trim().length > 0 && code.trim().length === 4;
  const go = () => { if (!ok || joining) return; storage.set('eq-name', name); storage.set('eq-emoji', emoji); onJoin(name.trim(), emoji, code.trim()); };
  const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') go(); };
  return (
    <main className="phone">
      <h1 className="phone-show" style={{ '--len': 10 } as React.CSSProperties}>Mitspielen</h1>
      <label className="phone-label" htmlFor="name">Dein Name</label>
      <input id="name" className="field" maxLength={16} autoComplete="nickname" value={name} enterKeyHint="go" onKeyDown={onEnter} onChange={(e) => setName(e.target.value)} placeholder="z. B. Toni" />
      <div className="phone-label">Dein Zeichen</div>
      <div className="emoji-grid">
        {EMOJIS.map((e) => <button key={e} className={e === emoji ? 'sel' : ''} onClick={() => setEmoji(e)} aria-label={`Zeichen ${e}`}>{e}</button>)}
      </div>
      {!room && (
        <>
          <label className="phone-label" htmlFor="room">Raumcode (steht am Fernseher)</label>
          <input id="room" className="field" maxLength={4} autoCapitalize="characters" value={code} enterKeyHint="go" onKeyDown={onEnter} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD" />
        </>
      )}
      {error && <div className="bad">{error}</div>}
      <div className="lockbar"><button className="btn main block" disabled={!ok || joining} onClick={go}>{joining ? 'Wird gesendet …' : 'Los geht’s'}</button></div>
    </main>
  );
}

/** Somebody of this name is in the game but offline: the same person with another phone, or a namesake? */
function IsItYou({ name, joining, onAnswer }: { name: string; joining: boolean; onAnswer: (yes: boolean) => void }) {
  return (
    <main className="phone">
      <div className="phone-wait"><div role="status">
        <p>{name} spielt schon mit und ist gerade offline.</p>
        <h1>Bist du das?</h1>
        <p>Mit „Ja“ spielst du hier mit allen Punkten weiter.</p>
      </div></div>
      <div className="lockbar">
        <button className="btn main block" disabled={joining} onClick={() => onAnswer(true)}>{joining ? 'Wird gesendet …' : `Ja, ich bin ${name}`}</button>
        <button className="btn block" disabled={joining} onClick={() => onAnswer(false)}>Nein, neu mitspielen</button>
      </div>
    </main>
  );
}

/** Nothing to do here: your own color and sign fill the phone, the same as your tile on the TV. */
function Waiting({ emoji, over, title, children, extra }: { emoji: string; over?: string; title: string; children?: React.ReactNode; extra?: React.ReactNode }) {
  return <div className="phone-wait"><div><span className="sign">{emoji}</span>{over && <p>{over}</p>}<h1 className={title.length > 36 ? 'long' : ''}>{title.replaceAll(' · ', '\u00a0· ')}</h1>{children && <p>{children}</p>}{extra}</div></div>;
}

/** Who everybody is waiting for, on the turn's white. On your own phone the whole page is white already. */
function TurnBar({ t, mine, big }: { t: Turn; mine: boolean; big?: boolean }) {
  return (
    <div className={`turnbar ${mine ? 'mine' : ''} ${t.over ? 'over' : ''} ${big ? 'big' : ''}`} role="status">
      {!mine && <Avatar p={t} size={big ? 3 : 1.6} />}
      <div><b style={{ '--len': t.name.length } as React.CSSProperties}>{!mine ? t.name : t.over ? t.you : 'Du bist dran!'}</b>{!(mine && t.over) && <span>{mine ? t.you : t.others}</span>}</div>
    </div>
  );
}

const myTurn = (v: PlayerView | null) => !!v?.turn && !v.turn.over && v.turn.pid === v.me?.id;

function phoneLook(v: PlayerView | null): PhoneLook {
  if (!v?.me || v.phase === 'intro') return '';
  if (myTurn(v)) return 'turn';
  const c = v.phase === 'round' ? v.control : null;
  if (!c || c.ui === 'wait' || (c.ui === 'smart10' && !c.myTurn)) return 'own';
  if (c.ui !== 'buzzer') return '';
  return ({ ready: 'go', waiting: '', won: 'own', locked: 'off', out: 'off' } as const)[buzzerState(c)];
}

export function Play() {
  const roomFromUrl = new URLSearchParams(location.search).get('room')?.toUpperCase() ?? '';
  const [needJoin, setNeedJoin] = useState(false);
  const [error, setError] = useState('');
  // Sent again after a broken connection. The key makes sure that the server never takes it for a second person.
  const request = useRef<JoinRequest | null>(null);
  const [taken, setTaken] = useState<{ name: string; request: JoinRequest } | null>(null);
  const [joining, setJoining] = useState(false);
  const settled = () => { request.current = null; setJoining(false); };
  const conn = useConn<PlayerView>(() => ({ role: 'player', token: storage.get(TOKEN) }), {
    joined: (m: { token: string }) => { storage.set(TOKEN, m.token); setNeedJoin(false); setError(''); setTaken(null); settled(); },
    'need-join': () => {
      storage.set(TOKEN, null);
      setNeedJoin(true);
      if (request.current) conn.emit('join', request.current);
    },
    'join-error': (m: { message: string }) => { setError(m.message); setTaken(null); settled(); },
    'join-taken': (m: { name: string }) => { if (request.current) setTaken({ name: m.name, request: request.current }); setError(''); settled(); },
  });
  const v = conn.view;
  useRoundAccent(v?.round?.kind);
  // The TV uncovers the places one by one; this phone keeps its own place to itself until then.
  const groups = placeGroups((v?.scores ?? []).map((score) => ({ score })));
  const { shown, closing } = ceremonyStep(serverNow() - (v?.endedAt ?? 0), groups.length);
  useTicker(v?.phase === 'end' && !closing, 200);

  const c = v?.phase === 'round' ? v.control : null;
  useTicker(c?.ui === 'buzzer' && !!c.lockedUntil && serverNow() < c.lockedUntil, 100);
  usePhoneLook(needJoin ? '' : phoneLook(v), v?.me?.color, v?.round?.kind);

  const onTurn = myTurn(v);
  // Browsers allow sound only after a touch, and iPhones take it away again when the page was in the background.
  useEffect(() => {
    const events = ['touchend', 'click'] as const;
    for (const e of events) window.addEventListener(e, unlockAudio);
    return () => { for (const e of events) window.removeEventListener(e, unlockAudio); };
  }, []);
  // Calls whoever looked away. The hot seat only once: up to 15 questions follow each other there.
  const seated = useRef(false);
  const hotSeat = c?.ui === 'hotseat';
  const inRound = v?.phase === 'round';
  useEffect(() => { if (!inRound) seated.current = false; }, [inRound]);
  useEffect(() => {
    if (!onTurn || (hotSeat && seated.current)) return;
    if (hotSeat) seated.current = true;
    navigator.vibrate?.([120, 70, 120]);
    play('turn');
  }, [onTurn]);

  const join = (r: JoinRequest) => {
    request.current = r;
    setJoining(true);
    conn.emit('join', r);
  };
  if (needJoin && taken) return <IsItYou name={taken.name} joining={joining} onAnswer={(yes) => join({ ...taken.request, claim: yes ? 'yes' : 'no' })} />;
  if (needJoin) return <Join room={roomFromUrl} error={error} joining={joining} onJoin={(name, emoji, room) => join({ name, emoji, room, key: newId(), claim: 'ask' })} />;
  if (!v || !v.me) return <main className="phone"><div className="phone-wait">{conn.connected ? 'Einen Moment …' : 'Verbinde mit dem Spiel … (gleiches WLAN?)'}</div></main>;

  const me = v.me;
  const place = v.scores.indexOf(me.score) + 1;
  const placeSecret = v.secretScores || (v.phase === 'end' && groups.findIndex((g) => g.place === place) >= shown);

  let body: React.ReactNode;
  if (v.phase === 'lobby') body = <Waiting emoji={me.emoji} title="Du bist drin!">Schau auf den Fernseher.</Waiting>;
  else if (v.phase === 'intro' && v.round) {
    body = (
      <>
        <div className="phone-label">Runde {v.roundIndex + 1}/{v.roundCount}{v.round.multiplier !== 1 && <> · <span className="pts">×{String(v.round.multiplier).replace('.', ',')} Punkte</span></>}</div>
        <h1 className="phone-show" style={{ '--len': Math.max(...v.round.title.split(' ').map((w) => w.length)) } as React.CSSProperties}>{v.round.title}</h1>
        <ul className="phone-rules">{v.round.rules.map((r) => <li key={r}>{r}</li>)}</ul>
      </>
    );
  } else if (c?.ui === 'wait' && v.turn) body = <TurnBar t={v.turn} mine={v.turn.pid === me.id} big />;
  else if (c?.ui === 'wait') body = <Waiting emoji={me.emoji} over={c.title} title={c.text ?? 'Schau auf den Fernseher.'} />;
  else if (c) {
    // The hot seat keeps its line with the level, and whoever guesses along has a question of their own to read.
    const bar = v.turn && c.ui !== 'hotseat' && (onTurn || c.ui === 'smart10' || c.ui === 'buzzer');
    body = (
      <>
        {bar && <TurnBar t={v.turn!} mine={v.turn!.pid === me.id} />}
        <Control key={controlKey(c)} c={onTurn && bar ? { ...c, title: '' } : c} act={conn.act} deadline={v.paused ? null : v.deadline} />
      </>
    );
  }
  else if (v.phase === 'end' && placeSecret) body = <Waiting emoji={me.emoji} title="Siegerehrung!">Schau auf den Fernseher.</Waiting>;
  else if (v.phase === 'end') body = <Waiting emoji={me.emoji} title={place === 1 ? 'Du hast gewonnen!' : `Platz ${place}`} extra={closing && v.honors.map((h) => <div key={h.title} className="honor"><b>{h.title}</b><span>{h.text}</span></div>)}>{place > 1 && `von ${v.scores.length} · `}{fmt(me.score)} Punkte</Waiting>;
  else body = <Waiting emoji={me.emoji} title={`Platz ${place}`}>von {v.scores.length} · {fmt(me.score)} Punkte</Waiting>;

  return (
    <main className="phone">
      <header className="phone-head">
        <Avatar p={me} size={1.2} />
        <span className="name">{me.name}</span>
        {!placeSecret && v.phase !== 'lobby' && <span>Platz {place}</span>}
        <span className="pts num">{fmt(me.score)}</span>
      </header>
      <section className="phone-body">{body}</section>
      {v.paused && <div className="overlay">Kurze Pause</div>}
      {!conn.connected && <div className="overlay">Verbinde neu …</div>}
    </main>
  );
}
