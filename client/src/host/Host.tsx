import { useState } from 'react';
import type { GameMode, GameLength, GameSettings, HostAction, HostView, MusicLevel, QuestionType, RoundKind } from '../../../shared/types.ts';
import { buildPlan, freshGames, minutesLabel, planMinutes } from '../../../server/plan.ts';
import { parseNumber } from '../../../shared/number.ts';
import { storage, useConn } from '../socket.ts';
import { OwnQuestions } from './OwnQuestions.tsx';
import { AutoNext, Avatar, Countdown, fmt, names, useRoundAccent } from '../ui/bits.tsx';

const MODES: { id: GameMode; label: string }[] = [
  { id: 'ultimate', label: 'Ultimate' }, { id: 'board', label: 'Das Board' }, { id: 'million', label: 'Die Million' },
  { id: 'smart10', label: 'Zehn auf einen Streich' }, { id: 'q1', label: 'Ein Hinweis ist falsch' }, { id: 'estimate', label: 'Näher dran' }, { id: 'blitz', label: 'Tempo' },
];
const LENGTHS: { id: GameLength; label: string }[] = [{ id: 'short', label: 'Kurz' }, { id: 'medium', label: 'Mittel' }, { id: 'long', label: 'Lang' }];
const ROUND_LABELS: Record<RoundKind, string> = { blitz: 'Tempo', board: 'Das Board', estimate: 'Näher dran', million: 'Die Million', smart10: 'Zehn auf einen Streich', q1: 'Ein Hinweis ist falsch', finale: 'Finale' };
const MUSIC: { id: MusicLevel; label: string }[] = [{ id: 'off', label: 'Aus' }, { id: 'low', label: 'Leise' }, { id: 'high', label: 'Laut' }];
const STOCK: Record<QuestionType, string> = { mc: 'Auswahlfragen', estimate: 'Schätzfragen', order: 'Reihenfolgen', smart10: 'Zehner-Fragen', q1: 'Rätsel' };
const PIN = 'eq-pin';
const times = (m: number) => `×${String(m).replace('.', ',')}`;

function Login({ onPin, failed }: { onPin: (pin: string) => void; failed: boolean }) {
  const [pin, setPin] = useState('');
  return (
    <main className="host">
      <header><b>Spielleitung</b></header>
      <p className="muted">Die PIN steht im Terminal, in dem der Server läuft.</p>
      <input className="field num" inputMode="numeric" autoFocus value={pin} onChange={(e) => setPin(e.target.value)} placeholder="PIN" onKeyDown={(e) => e.key === 'Enter' && onPin(pin)} />
      {failed && <div className="bad">Falsche PIN.</div>}
      <button className="btn main" onClick={() => onPin(pin)}>Anmelden</button>
    </main>
  );
}

function Setup({ v, send }: { v: HostView; send: (a: HostAction) => void }) {
  const [s, setS] = useState<GameSettings>(v.settings);
  const plan = buildPlan(s, () => 0.5);
  const people = v.players.length || 4; // nobody there yet: a usual evening
  const fresh = freshGames(plan, people, v.catalog);
  const movable = plan.filter((r) => r.kind !== 'finale');
  const move = (i: number, by: -1 | 1) => {
    const order = movable.map((r) => r.kind);
    [order[i], order[i + by]] = [order[i + by], order[i]];
    setS({ ...s, order });
  };
  const toggle = (k: RoundKind) => setS({ ...s, disabled: s.disabled.includes(k) ? s.disabled.filter((x) => x !== k) : [...s.disabled, k] });
  return (
    <section className="card" style={{ display: 'grid', gap: 12 }}>
      <h2>Spiel einrichten</h2>
      <div className="seg">
        <button className={`btn ${s.noHost ? '' : 'selected'}`} aria-pressed={!s.noHost} onClick={() => setS({ ...s, noHost: false })}>Mit Quizmaster</button>
        <button className={`btn ${s.noHost ? 'selected' : ''}`} aria-pressed={!!s.noHost} onClick={() => setS({ ...s, noHost: true })}>Ohne Quizmaster</button>
      </div>
      <div className="muted">{s.noHost ? 'Alle spielen mit. Das Spiel wertet selbst und läuft automatisch weiter, die Lösungen bleiben hier ausgeblendet.' : 'Eine Person moderiert, sieht die Lösungen und spielt nicht mit.'}</div>
      <div className="seg">{MODES.map((m) => <button key={m.id} className={`btn ${s.mode === m.id ? 'selected' : ''}`} onClick={() => setS({ ...s, mode: m.id })}>{m.label}</button>)}</div>
      <div className="seg">
        {LENGTHS.map((l) => {
          const p = buildPlan({ ...s, length: l.id }, () => 0.5);
          // Single modes are always one round (length = number of questions), so only Ultimate shows a count.
          const n = s.mode === 'ultimate' ? p.length : 0;
          return <button key={l.id} className={`btn ${s.length === l.id ? 'selected' : ''}`} onClick={() => setS({ ...s, length: l.id })}><span className="length"><b>{l.label}</b>{p.length > 0 && <small>{minutesLabel(planMinutes(p, people))}{n > 0 && ` · ${n} ${n === 1 ? 'Runde' : 'Runden'}`}</small>}</span></button>;
        })}
      </div>
      <div className="muted">Die Minuten gelten für zügiges Spielen{v.players.length > 1 ? ` zu ${v.players.length}` : ''}. Wer viel plaudert, braucht länger.</div>
      {s.mode === 'ultimate' && (
        <>
          <div className="muted">Runden (antippen zum Weglassen):</div>
          <div className="seg">
            {(Object.keys(ROUND_LABELS) as RoundKind[]).map((k) => <button key={k} data-round={s.disabled.includes(k) ? undefined : k} aria-pressed={!s.disabled.includes(k)} className="btn small" onClick={() => toggle(k)}>{ROUND_LABELS[k]}</button>)}
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={s.shuffle} onChange={(e) => setS({ ...s, shuffle: e.target.checked })} /> Reihenfolge zufällig (Finale bleibt am Ende)</label>
        </>
      )}
      {s.mode === 'ultimate' && !s.shuffle && plan.length > 0 ? (
        <>
          <div className="muted">Ablauf (mit den Pfeilen verschieben, späte Runden zählen mehr):</div>
          <ol className="plan-list">
            {plan.map((r, i) => (
              <li key={i}>
                <i className="swatch" data-round={r.kind} /><span className="muted num">{i + 1}.</span>
                <span className="n">{r.title}{r.multiplier !== 1 && <b className="gold"> {times(r.multiplier)}</b>}</span>
                {r.kind === 'finale' ? <span className="muted">immer am Ende</span> : (
                  <>
                    <button className="btn small" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`${r.title} nach vorne`}>▲</button>
                    <button className="btn small" disabled={i === movable.length - 1} onClick={() => move(i, 1)} aria-label={`${r.title} nach hinten`}>▼</button>
                  </>
                )}
              </li>
            ))}
          </ol>
        </>
      ) : <div className="muted">Ablauf: {s.mode === 'ultimate' && s.shuffle ? 'wird beim Start gemischt' : plan.map((r) => `${r.title}${r.multiplier !== 1 ? ` ${times(r.multiplier)}` : ''}`).join(' → ') || '—'}</div>}
      {v.catalog.own.total > 0 ? (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={s.ownFirst !== false} onChange={(e) => setS({ ...s, ownFirst: e.target.checked })} />
          Eigene Fragen bevorzugen ({v.catalog.own.unused} von {v.catalog.own.total} unbenutzt)
        </label>
      ) : null}
      <button className="btn main" disabled={v.players.length === 0 || plan.length === 0} onClick={() => send({ type: 'start', settings: s })}>
        {v.players.length === 0 ? 'Warte auf Spieler …' : `Spiel starten mit ${v.players.length} Spieler${v.players.length === 1 ? '' : 'n'}`}
      </button>
      <div className="muted" style={{ fontSize: '0.85rem' }}>
        {plan.length > 0 && <>{fresh > 0 ? `Neue Fragen reichen noch für etwa ${fresh} ${fresh === 1 ? 'solches Spiel' : 'solche Spiele'}, danach kommen` : 'Für dieses Spiel sind nicht mehr genug neue Fragen da. Es kommen auch'} die ältesten zuerst wieder. </>}
        Unbenutzt: {(Object.keys(STOCK) as QuestionType[]).map((t) => `${fmt(v.catalog.unused[t])} von ${fmt(v.catalog.questions[t])} ${STOCK[t]}`).join(' · ')}.
        {' '}<button className="btn small" onClick={() => confirm('Alle Fragen wieder als unbenutzt markieren?') && send({ type: 'resetUsed' })}>zurücksetzen</button>
      </div>
    </section>
  );
}

/** Who has won how often. Only in the lobby: during the ceremony the TV tells it. */
function Wins({ v, send }: { v: HostView; send: (a: HostAction) => void }) {
  const last = v.lastGame;
  const drop = (g: NonNullable<typeof last>) => {
    const when = new Date(g.endedAt).toLocaleString('de-AT', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
    if (confirm(`Spiel vom ${when} nicht werten? Gewonnen: ${names(g.winners)}. Das lässt sich nicht rückgängig machen.`)) send({ type: 'dropGame' });
  };
  return (
    <section className="card wins">
      <h2>Siege</h2>
      <table className="num">
        <thead><tr><th>Name</th><th>Heute</th><th>Insgesamt</th><th>Spiele</th></tr></thead>
        <tbody>{v.tally.map((r) => <tr key={r.name}><td>{r.emoji} {r.name}</td><td>{r.tonight}</td><td className="gold">{r.total}</td><td>{r.games}</td></tr>)}</tbody>
      </table>
      {last && <button className="btn small quiet" onClick={() => drop(last)}>Letztes Spiel nicht werten</button>}
    </section>
  );
}

function Players({ v, send }: { v: HostView; send: (a: HostAction) => void }) {
  const adjust = (name: string, pid: string) => {
    const input = prompt(`Punkte für ${name} ändern um … (z. B. 450 oder -150)`);
    if (!input) return;
    const delta = Math.round(parseNumber(input) ?? 0);
    if (delta !== 0) send({ type: 'adjust', pid, delta });
  };
  return (
    <section className="card plist">
      <h2>Spieler ({v.players.length}) · Raum {v.roomCode}</h2>
      {v.players.map((p) => (
        <div key={p.id} className={`p ${p.connected ? '' : 'offline'}`}>
          <Avatar p={p} />
          <span className="n">{p.name}{!p.connected && ' (offline)'}</span>
          <button className="btn small num" onClick={() => adjust(p.name, p.id)} aria-label={`Punkte von ${p.name} ändern (${fmt(p.score)})`}><span className="gold">{fmt(p.score)}</span> ±</button>
          <button className="btn small" onClick={() => { const n = prompt('Neuer Name', p.name); if (n) send({ type: 'rename', pid: p.id, name: n }); }} aria-label={`${p.name} umbenennen`}>✏️</button>
          <button className="btn small kick" onClick={() => confirm(`${p.name} entfernen? Punkte gehen verloren.`) && send({ type: 'kick', pid: p.id })} aria-label={`${p.name} entfernen`}>✕</button>
        </div>
      ))}
    </section>
  );
}

/** The TV shows the code only in the lobby. Here it stays in reach for whoever drops out in the middle of a game. */
function Rejoin({ v }: { v: HostView }) {
  const gone = v.players.filter((p) => !p.connected).map((p) => p.name);
  return (
    <section className="card rejoin">
      <img src={v.qr} alt="QR-Code zum Mitspielen" />
      <div>
        <h2>Zurück ins Spiel</h2>
        {gone.length > 0 && <p role="status"><b>{names(gone)}</b> {gone.length > 1 ? 'sind' : 'ist'} offline.</p>}
        <p>Code scannen, dann geht es mit allen Punkten weiter. Auf einem anderen Handy denselben Namen eingeben.</p>
        <p className="muted">{v.joinUrl}</p>
      </div>
    </section>
  );
}

export function Host() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const conn = useConn<HostView>(() => (storage.get(PIN) ? { role: 'host', pin: storage.get(PIN) } : null), {
    auth: (m: { ok: boolean }) => { setAuthed(m.ok); if (!m.ok) storage.set(PIN, null); },
  });
  const v = conn.view;
  useRoundAccent(v?.round?.kind);
  const send = conn.host;

  if (!authed || !v) {
    return <Login failed={authed === false} onPin={(pin) => { storage.set(PIN, pin); conn.emit('hello', { role: 'host', pin }); }} />;
  }

  const phaseButton =
    v.phase === 'intro' ? { label: `▶ ${v.round?.title} starten`, action: { type: 'next' } as HostAction }
      : v.phase === 'scores' ? { label: '▶ Nächste Runde', action: { type: 'next' } as HostAction } : null;

  return (
    <main className="host">
      <header>
        <b>{v.phase === 'lobby' ? 'Lobby' : v.phase === 'end' ? 'Spielende' : `Runde ${v.roundIndex + 1}/${v.roundCount}: ${v.round?.title ?? ''}`}</b>
        {v.phase !== 'lobby' && (
          <span className="seg" style={{ flex: 'none' }}>
            <button className="btn small" onClick={() => send({ type: v.paused ? 'resume' : 'pause' })}>{v.paused ? '▶ Weiter' : '⏸ Pause'}</button>
            <button className="btn small" onClick={() => confirm('Spiel abbrechen und zurück zur Lobby?') && send({ type: 'toLobby' })}>Lobby</button>
          </span>
        )}
      </header>
      {!conn.connected && <div className="bad">Verbinde neu …</div>}
      {v.noPhones && <div className="bad" role="status">Kein Handy erreichbar. Das Spiel geht von selbst weiter, sobald sie zurück sind.</div>}
      {conn.waiting.length > 0 && <button className="btn main" onClick={() => send({ type: 'goAhead' })}>Ohne {names(conn.waiting)} weiter</button>}

      {v.phase === 'lobby' && <Setup v={v} send={send} />}
      {v.phase === 'lobby' && <OwnQuestions total={v.catalog.own.total} own={conn.own} />}
      {v.autoNextAt !== null && !v.paused && <div className="muted"><AutoNext at={v.autoNextAt} paused={v.paused} />läuft von selbst</div>}
      {phaseButton && <button className="btn main" onClick={() => send(phaseButton.action)}>{phaseButton.label}</button>}
      {v.phase === 'end' && <button className="btn main" onClick={() => send({ type: 'toLobby' })}>Zurück zur Lobby (neues Spiel)</button>}

      {v.phase === 'round' && v.stage && (
        <section className="card" style={{ display: 'grid', gap: 10 }}>
          <h2>{v.stage.title}</h2>
          <Countdown deadline={v.deadline} paused={v.paused} />
          {v.stage.answer && <div className="answer">✔︎ {v.stage.answer}</div>}
          <div className="lines">{v.stage.lines.map((l, i) => <div key={i}>{l}</div>)}</div>
          <div className="buttons">
            {v.stage.buttons.map((b, i) => <button key={i} className={`btn ${b.tone ?? ''}`} disabled={v.paused} onClick={() => send(b.action)}>{b.label}</button>)}
          </div>
          <button className="btn small quiet" style={{ justifySelf: 'end' }} onClick={() => confirm('Frage melden? Sie wird ersetzt und nie wieder gestellt.') && send({ type: 'flag' })}>🚩 Frage melden & ersetzen</button>
        </section>
      )}

      {v.undo && v.phase !== 'lobby' && (
        <button className="btn" disabled={v.paused} onClick={() => send({ type: 'undo' })}>↩ Rückgängig: {v.undo}</button>
      )}

      <section className="card music" role="group" aria-label="Musik am Fernseher">
        <h2>Musik</h2>
        <div className="seg">{MUSIC.map((m) => <button key={m.id} className={`btn ${v.music === m.id ? 'selected' : ''}`} aria-pressed={v.music === m.id} onClick={() => send({ type: 'music', level: m.id })}>{m.label}</button>)}</div>
      </section>
      <Players v={v} send={send} />
      {v.tally.length > 0 && <Wins v={v} send={send} />}
      {v.qr ? <Rejoin v={v} /> : <p className="muted" style={{ fontSize: '0.85rem' }}>Spieler beitreten über: {v.joinUrl}</p>}
    </main>
  );
}
