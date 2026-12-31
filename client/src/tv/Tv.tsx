import { Fragment, useEffect, useRef, useState } from 'react';
import { type PlaceGroup, ceremonyStep, placeGroups } from '../../../shared/ceremony.ts';
import type { PlayerInfo, TvView } from '../../../shared/types.ts';
import { serverNow, useConn, useTicker } from '../socket.ts';
import { audioContext, play, setMusic, unlockAudio } from '../sound.ts';
import { AutoNext, Avatar, fmt, names as list, useFitRow, useFitText, useRoundAccent, useTimeLeft } from '../ui/bits.tsx';
import { Music, moodFor } from './music.ts';
import { Stage, clockRuns, stageLook } from './stages.tsx';

type S = Record<string, any>;

/** Highlight per player in the bottom strip, derived from the current round. */
function chipState(stage: S | null, pid: string): '' | 'active' | 'done' | 'out' {
  if (!stage) return '';
  const has = (k: string) => Array.isArray(stage[k]) && stage[k].includes(pid);
  switch (stage.kind) {
    case 'blitz': case 'estimate': return has('answered') ? 'done' : '';
    case 'board': return stage.buzzed === pid ? 'active' : has('tried') ? 'out' : '';
    case 'million': return stage.hot === pid ? 'active' : stage.stage === 'fastest' && has('ffAnswered') ? 'done' : '';
    case 'smart10': {
      const o = (stage.order as S[]).find((x) => x.pid === pid);
      return stage.turn === pid ? 'active' : o?.status === 'out' ? 'out' : o?.status === 'passed' ? 'done' : '';
    }
    case 'q1': return (stage.locked as S[]).some((l) => l.pid === pid) ? 'done' : '';
    case 'finale': return stage.stage === 'wager' ? (has('wagered') ? 'done' : '') : has('answered') ? 'done' : '';
  }
  return '';
}

function PlayerStrip({ v }: { v: TvView }) {
  const ref = useFitRow<HTMLElement>();
  const recent = v.awards.filter((a) => serverNow() - a.at < 2600);
  useTicker(recent.length > 0, 500);
  return (
    <footer ref={ref} className="tv-strip">
      {v.players.map((p) => (
        <div key={p.id} className={`chip ${v.turn?.pid === p.id && !v.turn.over ? 'active' : chipState(v.stage as S | null, p.id)} ${p.connected ? '' : 'offline'}`}>
          <Avatar p={p} />
          <span>{p.name}</span>
          {!v.secretScores && <span className="score num">{fmt(p.score)}</span>}
          {recent.filter((a) => a.pid === p.id).slice(-1).map((a) => (
            <span key={a.id} className={`fly ${a.delta > 0 ? 'good' : 'bad'}`}>{a.delta > 0 ? '+' : ''}{fmt(a.delta)}</span>
          ))}
        </div>
      ))}
    </footer>
  );
}

/** Length of a name in average letters, for sizing it in CSS: M and W are nearly twice as wide. */
const nameLen = (name: string) => name.length + 0.75 * (name.match(/[MWmw]/g)?.length ?? 0);

const times = (m: number) => `×${String(m).replace('.', ',')}`;

/** Where tile `i` of `n` sits on the lobby wall (in %). Every row fills the full width, so there is never a hole. */
function wallTile(i: number, n: number): React.CSSProperties {
  const rows = Math.round(Math.sqrt(n));
  const rowOf = (k: number) => Math.floor((k * rows) / n);
  const row = Array.from({ length: n }, (_, k) => k).filter((k) => rowOf(k) === rowOf(i));
  return { left: `${(row.indexOf(i) / row.length) * 100}%`, width: `${100 / row.length}%`, top: `${(rowOf(i) / rows) * 100}%`, height: `${100 / rows}%` };
}

/** How to join on the left; on the right a wall that fills up with everyone who is in. */
function Lobby({ v, audio }: { v: TvView; audio: boolean }) {
  const host = new URL(v.joinUrl).host;
  return (
    <>
      <section className="join">
        <img src={v.qr} alt="QR-Code zum Mitspielen" />
        <p>Code mit der Handy-Kamera scannen oder im Browser öffnen:</p>
        <b className="join-url" style={{ '--len': host.length + 5 } as React.CSSProperties}>{host}/play</b>
        <p className="join-code">Raum <b className="display">{v.roomCode}</b></p>
        <p className="join-host">Spiel einrichten und starten: {host.length > 30 ? <>gleiche Adresse mit <b>/host</b></> : <b>{host}/host</b>}<br />Die PIN steht im Terminal.</p>
        {!audio && <p className="sound-hint">🔇 Ton ist aus: einmal klicken oder OK auf der Fernbedienung drücken</p>}
      </section>
      <section className="wall">
        {v.players.length === 0 && <div className="wall-empty"><h1 className="display"><span>The</span> <span>Epic</span> <span>Quiz</span></h1><p>Noch niemand da. Wer ist zuerst drin?</p></div>}
        {v.players.map((p, i) => (
          <div key={p.id} className="tile-player" style={{ ...wallTile(i, v.players.length), '--c': p.color, '--len': Math.max(4, nameLen(p.name)) } as React.CSSProperties}>
            <div><span>{p.emoji}</span><b className="display">{p.name}</b></div>
          </div>
        ))}
      </section>
    </>
  );
}

/** Whose phone lags or holds the game up, so the room knows it is the Wi-Fi and not the game. */
function WeakSignal({ v, waiting }: { v: TvView; waiting: string[] }) {
  if (waiting.length > 0) return <div className="weak-signal waiting" role="status">⏳ Warte auf {waiting.length > 3 ? `${waiting.length} Geräte` : list(waiting)} …</div>;
  const names = v.players.filter((p) => p.weak && p.connected).map((p) => p.name);
  if (names.length === 0) return null;
  return <div className="weak-signal" role="status">📶 Schlechter Empfang: {names.length > 3 ? `${names.length} Handys` : names.join(', ')}</div>;
}

function PlanLine({ v }: { v: TvView }) {
  return (
    <div className="planline">
      {v.plan.map((r, i) => (
        <span key={i} className={i === v.roundIndex ? 'now' : i < v.roundIndex ? 'past' : ''}>{r.title}{r.multiplier !== 1 ? ` ${times(r.multiplier)}` : ''}</span>
      ))}
    </div>
  );
}

function Intro({ v }: { v: TvView }) {
  const r = v.round!;
  return (
    <section className="intro" key={v.roundIndex}>
      <div className="tv-sub">Runde {v.roundIndex + 1} von {v.roundCount}</div>
      <h1 style={{ '--len': r.title.length } as React.CSSProperties}>{r.title.split(' ').map((w, i) => <Fragment key={i}>{i > 0 && ' '}<span>{w}</span></Fragment>)}</h1>
      <h2>{r.subtitle}{r.multiplier !== 1 && <> · <span className="mult">{times(r.multiplier)} Punkte</span></>}</h2>
      <ul>{r.rules.map((x) => <li key={x}>{x}</li>)}</ul>
    </section>
  );
}

/** Who leads now, as a sentence. `was` is the score before the round. */
function leadLine(players: PlayerInfo[], was: (p: PlayerInfo) => number): string {
  const leaders = (score: (p: PlayerInfo) => number) => players.filter((p) => score(p) === Math.max(...players.map(score)));
  const now = leaders((p) => p.score);
  if (now.length > 1) return now.length === players.length ? 'Gleichstand!' : now.length === 2 ? `${now[0].name} & ${now[1].name} führen` : `${now.length} teilen sich Platz 1`;
  const before = leaders(was);
  return `${now[0]?.name ?? ''} ${before.length === 1 && before[0] === now[0] ? 'bleibt vorne' : 'geht in Führung'}`;
}

/** A race: everyone starts where they stood before the round, then moves to where they are now. */
function Scores({ v }: { v: TvView }) {
  const [moved, setMoved] = useState(!v.before);
  useEffect(() => { const t = setTimeout(() => setMoved(true), 1800); return () => clearTimeout(t); }, []);
  const was = (p: PlayerInfo) => (v.before ? v.before[p.id] ?? 0 : p.score);
  const score = moved ? (p: PlayerInfo) => p.score : was;
  const order = [...v.players].sort((a, b) => score(b) - score(a));
  const top = Math.max(1, ...v.players.flatMap((p) => [p.score, was(p)]));
  const headline = moved ? leadLine(v.players, was) : 'Zwischenstand';
  return (
    <section className="race" style={{ '--n': v.players.length } as React.CSSProperties}>
      <h1 key={headline} className="display" style={{ '--len': nameLen(headline) } as React.CSSProperties}>{headline}</h1>
      <div className="race-track">
        {v.players.map((p) => {
          const delta = p.score - was(p);
          const at = order.indexOf(p);
          return (
            <div key={p.id} className="race-row" style={{ '--c': p.color, '--at': at, '--w': 0.38 + (0.4 * Math.max(0, score(p))) / top, zIndex: order.length - at } as React.CSSProperties}>
              <i className="race-bar" />
              <span className="race-name"><b className="display">{order.findIndex((o) => score(o) === score(p)) + 1}</b>{p.emoji}<b className="display" style={{ '--len': nameLen(p.name) } as React.CSSProperties}>{p.name}</b></span>
              <span className="race-points num"><b className="gold">{fmt(score(p))}</b>{delta !== 0 && <small className={delta < 0 ? 'bad' : ''}>{delta > 0 ? '+' : ''}{fmt(delta)}</small>}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** A strip of the next round's own stage. */
function NextUp({ v }: { v: TvView }) {
  const next = v.plan[v.roundIndex + 1];
  if (!next) return <div />;
  return (
    <footer className="next-up" data-round={next.kind}>
      <span>Als Nächstes</span><b className="flood-tag">{next.title}</b>{next.multiplier !== 1 && <span className="mult">{times(next.multiplier)} Punkte</span>}
    </footer>
  );
}

/** The last stage: steps rise from last place to first, then the winner's color takes the whole screen. */
function Ceremony({ groups, shown, drum }: { groups: PlaceGroup<PlayerInfo>[]; shown: number; drum: boolean }) {
  const done = shown === groups.length;
  const before = useRef(shown);
  useEffect(() => {
    if (shown > before.current) play(done ? 'fanfare' : 'reveal');
    before.current = shown;
  }, [shown, done]);

  const winners = groups.at(-1)?.players ?? [];
  const names = (ps: PlayerInfo[]) => ps.map((p) => p.name).join(' & ');
  const now = groups[shown - 1];
  const headline = done ? names(winners) : drum ? 'Und gewonnen hat …' : now ? `Platz ${now.place}: ${names(now.players)}` : 'Siegerehrung';
  const steps = groups.flatMap((g, gi) => g.players.map((p) => ({ p, g, gi })));
  return (
    <>
      <section className="ceremony-head" aria-live="polite">
        <h1 key={headline} className="display" style={{ '--len': nameLen(headline) } as React.CSSProperties}>{headline}</h1>
        {done && <p>{winners.length > 1 ? 'gewinnen mit je' : 'gewinnt mit'} {fmt(winners[0]?.score ?? 0)} Punkten</p>}
      </section>
      <div className="steps" style={{ '--n': steps.length } as React.CSSProperties}>
        {steps.map(({ p, g, gi }) => (
          <div key={p.id} className="step-slot" style={{ height: `${groups.length > 1 ? 45 + (55 * gi) / (groups.length - 1) : 100}%` }}>
            {gi < shown ? (
              <div className={`step ${g.place === 1 ? 'first' : ''}`} style={{ '--c': p.color, '--len': nameLen(p.name) } as React.CSSProperties}>
                <span className="step-emoji">{p.emoji}</span>
                <b className="display">{p.name}</b>
                <span className="num">{fmt(p.score)}</span>
              </div>
            ) : <span className="step-place display">{g.place}</span>}
          </div>
        ))}
      </div>
    </>
  );
}

/** What stays on until the next game: everybody's points and wins, and the awards. */
function Closing({ v, groups }: { v: TvView; groups: PlaceGroup<PlayerInfo>[] }) {
  const rows = [...groups].reverse().flatMap((g) => g.players.map((p) => ({ p, place: g.place })));
  const winners = groups.at(-1)?.players ?? [];
  const headline = `${list(winners.map((p) => p.name))} ${winners.length > 1 ? 'gewinnen' : 'gewinnt'}`;
  const counted = Object.keys(v.wins).length > 0; // not for a game played alone
  const who = (pid: string) => v.players.find((p) => p.id === pid);
  return (
    <section className={`closing ${v.honors.length ? '' : 'alone'}`} style={{ '--rows': rows.length } as React.CSSProperties}>
      <h1 className="display" style={{ '--len': nameLen(headline) } as React.CSSProperties}>{headline}</h1>
      <table className="num">
        <thead><tr><th /><th /><th>Punkte</th>{counted && <><th>Siege heute</th><th>insgesamt</th></>}</tr></thead>
        <tbody>
          {rows.map(({ p, place }) => (
            <tr key={p.id} style={{ '--c': p.color } as React.CSSProperties}>
              <td className="display">{place}</td><td><span className="who">{p.emoji} {p.name}</span></td><td className="gold">{fmt(p.score)}</td>
              {counted && <><td>{v.wins[p.id]?.tonight ?? 0}</td><td>{v.wins[p.id]?.total ?? 0}</td></>}
            </tr>
          ))}
        </tbody>
      </table>
      {v.honors.length > 0 && (
        <ul>
          {v.honors.map((h, i) => { const p = who(h.pid); return p && <li key={h.title} style={{ '--c': p.color, animationDelay: `${0.4 + i * 0.5}s` } as React.CSSProperties}><small>{h.title}</small><b className="display">{p.emoji} {p.name}</b><span className="num">{h.text}</span></li>; })}
        </ul>
      )}
    </section>
  );
}

/** The winner's color, or stripes if several share the first place. */
function WinnerFlood({ winners }: { winners: PlayerInfo[] }) {
  const stripes = winners.map((p, i) => `${p.color} ${(i / winners.length) * 100}% ${((i + 1) / winners.length) * 100}%`).join(', ');
  return <div className="winner-flood" style={{ background: `linear-gradient(100deg, ${stripes})` }} />;
}

/**
 * The stage is the clock: an area grows over the round's color as time runs out (its shape per round is in styles.css).
 * `--left` is the share of time left, 100 = nothing covered.
 */
function FloodClock({ v }: { v: TvView }) {
  const time = useTimeLeft(v.deadline, v.paused);
  const s = v.stage as S | null;
  let left = 100;
  if (v.phase === 'intro') left = 70;
  else if (s && clockRuns(s) && time) left = s.kind === 'smart10' ? Math.ceil(time.pct / 10) * 10 : time.pct; // in ten strides
  else if (s?.kind === 'million' && s.stage === 'locked') left = 25; // hold your breath
  return <div className="flood-clock" style={{ '--left': left } as React.CSSProperties} aria-hidden="true" />;
}

/** Plays along once sound is allowed. Silent while the connection is gone: nobody could turn it off. */
function useMusic(v: TvView | null, on: boolean, won: boolean) {
  const music = useRef<Music | null>(null);
  useEffect(() => {
    const ctx = on ? audioContext() : null;
    if (!ctx) return;
    const m = (music.current = new Music(ctx));
    setMusic(m);
    const t = setInterval(() => m.schedule(), 60);
    return () => { clearInterval(t); m.set('home', null, 'off'); setMusic(null); music.current = null; };
  }, [on]);
  // Without dependencies: also after the effect above has just created it.
  useEffect(() => { music.current?.set(v?.round?.kind ?? 'home', v && moodFor(v, won), v?.music ?? 'off'); });
}

export function Tv() {
  const [audio, setAudio] = useState(false);
  const conn = useConn<TvView>(() => ({ role: 'tv' }), {}, (e) => play(e.sound));
  const v = conn.view;
  useRoundAccent(v?.round?.kind);
  const stageRef = useFitText<HTMLElement>();
  const groups = placeGroups(v?.players ?? []);
  const step = ceremonyStep(serverNow() - (v?.endedAt ?? 0), groups.length);
  const won = v?.phase === 'end' && step.shown === groups.length;
  useTicker(v?.phase === 'end' && !step.closing, 100);
  useMusic(conn.connected ? v : null, audio, won);
  const enableAudio = () => { unlockAudio(); setAudio(true); };
  if (!v) return <div className="overlay">Verbinde …</div>;
  const flood = !!v.round && (v.phase === 'intro' || v.phase === 'round');
  const look = v.phase === 'round' && v.stage ? stageLook(v, v.stage as S) : null;
  return (
    <div style={look?.style} className={`tv ${flood ? 'flood' : ''} ${look?.className ?? ''} ${v.phase === 'end' ? 'ceremony' : ''} ${won ? 'won' : ''} ${v.phase === 'lobby' ? 'lobby' : v.phase === 'scores' ? 'between' : ''}`} onClick={enableAudio} onKeyDown={enableAudio} tabIndex={0}>
      {flood && <FloodClock v={v} />}
      {won && <WinnerFlood winners={groups.at(-1)?.players ?? []} />}
      <header className="tv-top">
        <div className="tv-brand">⚡ THE <span>EPIC</span> QUIZ</div>
        {v.round && v.phase === 'round' && (
          <div className="tv-roundtag">{v.round.title}{v.round.multiplier !== 1 && <span className="mult">{times(v.round.multiplier)}</span>}</div>
        )}
        {v.phase !== 'lobby' && <div className="tv-meta muted">
          <AutoNext at={v.autoNextAt} paused={v.paused} />
          {v.phase !== 'end' ? `Runde ${v.roundIndex + 1}/${v.roundCount} · ` : ''}Raum <b className="gold">{v.roomCode}</b>
          {!audio && <span> · 🔇 klicken für Ton</span>}
        </div>}
      </header>
      {/* Own keys: otherwise the lobby and the ceremony inherit the font size useFitText left on the last stage. */}
      {v.phase === 'lobby' ? <main key="lobby" className="tv-stage"><Lobby v={v} audio={audio} /></main> : v.phase === 'end' ? (step.closing ? <main key="closing" className="tv-stage" ref={stageRef}><Closing v={v} groups={groups} /></main> : <main key="end" className="tv-stage"><Ceremony groups={groups} shown={step.shown} drum={step.drum} /></main>) : <main key="stage" className="tv-stage" ref={stageRef}>
        {v.phase === 'intro' && <><Intro v={v} /><PlanLine v={v} /></>}
        {v.phase === 'round' && v.stage && <Stage v={v} s={v.stage as S} />}
        {v.phase === 'scores' && <Scores v={v} />}
      </main>}
      {v.phase === 'scores' ? <NextUp v={v} /> : v.phase !== 'lobby' && v.phase !== 'end' ? <PlayerStrip v={v} /> : <div />}
      <WeakSignal v={v} waiting={conn.waiting} />
      {v.paused && <div className="overlay">{v.noPhones ? 'Kein Handy erreichbar. Gleich geht es weiter …' : 'Kurze Pause'}</div>}
      {!conn.connected && <div className="overlay">Verbinde neu …</div>}
    </div>
  );
}
