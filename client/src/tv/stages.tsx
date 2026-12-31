import type { PlayerInfo, TvView } from '../../../shared/types.ts';
import { Notes, Avatar, LETTERS, Shield, StakesRow, fmt, fmtExact, useTimeLeft } from '../ui/bits.tsx';

type S = Record<string, any>;
type P = { v: TvView; s: S };

const byId = (v: TvView, pid: string): PlayerInfo | undefined => v.players.find((p) => p.id === pid);

function Options({ options, correct, dim = [], locked, voters, notes }: { options: string[]; correct?: number | null; dim?: number[]; locked?: number | null; voters?: (i: number) => React.ReactNode; notes?: string[] }) {
  return (
    <div className="tv-options">
      {options.map((o, i) => {
        const cls = correct !== null && correct !== undefined
          ? i === correct ? 'correct' : i === locked ? 'wrong' : 'dim'
          : dim.includes(i) ? 'dim' : i === locked ? 'locked' : '';
        return (
          <div key={i} className={`tv-option ${cls} ${notes?.[i] ? 'noted' : ''}`}>
            <b>{LETTERS[i]}</b><span>{dim.includes(i) && correct == null ? '' : o}</span>
            {voters && <span className="voters">{voters(i)}</span>}
            {notes?.[i] && <Notes note={notes[i]} />}
          </div>
        );
      })}
    </div>
  );
}

// ---------- shared pieces ----------
/**
 * Where the clock may run. Everywhere else a deadline means nothing to the room, or gives something away:
 * while a board question is being read, it would count down to the moment the buzzer opens.
 */
const CLOCK: Record<string, string[]> = {
  blitz: ['category', 'question'], estimate: ['question'], board: ['select', 'wager', 'open', 'answering'],
  million: ['fastest', 'question', 'audience', 'phone'], smart10: ['turn'], q1: ['hints'], finale: ['wager', 'answer'],
};
export const clockRuns = (s: S): boolean => !!CLOCK[s.kind]?.includes(s.stage) && !(s.stage === 'open' && s.buzzes.length > 0);

/** The board changes color with the buzzer: green when it opens, then the color of whoever was first. */
export function stageLook(v: TvView, s: S): { className: string; style?: React.CSSProperties } {
  if (s.kind !== 'board') return { className: '' };
  if (s.stage === 'wager') return { className: 'stake' };
  if (s.stage === 'open') return { className: 'go' };
  const buzzed = s.stage === 'answering' && s.buzzed ? byId(v, s.buzzed) : undefined;
  return buzzed ? { className: 'taken', style: { '--accent': buzzed.color } as React.CSSProperties } : { className: '' };
}

const len = (text: string) => ({ '--len': text.length }) as React.CSSProperties;

function Seconds({ v }: { v: TvView }) {
  const time = useTimeLeft(v.deadline, v.paused);
  return time && <div className={`flood-seconds num ${time.left < 4000 ? 'low' : ''}`} role="timer">{Math.ceil(time.left / 1000)}</div>;
}

/** First line of every stage: what is going on, and the seconds while the clock runs. */
function Top({ v, s, children }: P & { children: React.ReactNode }) {
  return <div className="flood-top"><div className="flood-tag">{children}</div>{clockRuns(s) && <Seconds v={v} />}</div>;
}

/** Points are the only gold thing on a stage. */
function Pts({ n, signed }: { n: number; signed?: boolean }) {
  return <span className={`pts num ${n < 0 ? 'minus' : ''}`}>{signed && n > 0 ? '+' : ''}{fmt(n)}</span>;
}

// ---------- Tempo ----------
function Blitz({ v, s }: P) {
  if (s.stage === 'category') {
    return (
      <>
        <Top v={v} s={s}>{s.chooser ? `${s.chooser} liegt hinten und wählt` : 'Kategorie wird gewählt'}</Top>
        <div className="flood-picks">
          {s.categoryOptions.map((c: S) => <div key={c.slug} className="tv-option">{c.emoji} {c.name}</div>)}
        </div>
      </>
    );
  }
  const results = s.results as Record<string, { choice: number; gained: number }>;
  const [fastest] = Object.entries(results).filter(([, r]) => r.gained > 0).sort(([, a], [, b]) => b.gained - a.gained);
  return (
    <>
      <Top v={v} s={s}>{s.category} {s.index + 1}/{s.count}</Top>
      <div className="tv-question" key={s.prompt}>{s.prompt}</div>
      <Options
        options={s.options} correct={s.correct}
        voters={s.stage === 'reveal' ? (i) => Object.entries(results).filter(([, r]) => r.choice === i).map(([pid]) => { const p = byId(v, pid); return p && <Avatar key={pid} p={p} />; }) : undefined}
      />
      {/* Always there, so the options do not jump when the answer is shown. */}
      <div className="tv-sub">{s.stage !== 'reveal' ? 'Je schneller, desto mehr Punkte' : fastest ? <>Am schnellsten: <b>{byId(v, fastest[0])?.name}</b></> : 'Das wusste niemand'}</div>
    </>
  );
}

// ---------- Näher dran ----------
/** One lane per guess: the line in the middle is the answer, the avatar slides in to where the guess landed. */
function Lanes({ v, s }: P) {
  const ranking = s.ranking as S[];
  const widest = Math.max(...ranking.map((r) => r.distance)) || 1;
  return (
    <div className="lanes">
      <div className="lane-row lane-legend"><span /><span><i>zu wenig</i><i>zu viel</i></span></div>
      {ranking.map((r, i) => {
        const p = byId(v, r.pid);
        // Square root: one wild guess must not squeeze everybody else onto the middle line.
        const x = Math.sign(r.guess - s.answer) * Math.sqrt(r.distance / widest) * 46;
        return p && (
          <div key={r.pid} className="lane-row">
            <span className="lane-name">{p.name}</span>
            <span className="lane"><span className="lane-dot" style={{ '--x': `${x}%`, '--from': r.guess < s.answer ? '-50%' : '50%', animationDelay: `${i * 0.15}s` } as React.CSSProperties}><Avatar p={p} /></span></span>
            <span className="num">{fmtExact(r.guess)}</span>
            <span>{r.gained > 0 && <Pts n={r.gained} signed />}</span>
          </div>
        );
      })}
    </div>
  );
}

function Estimate({ v, s }: P) {
  return (
    <>
      <Top v={v} s={s}>{s.tiebreak ? 'Gleichstand!' : `${s.category} ${s.index + 1}/${s.count}`}</Top>
      <div className={`tv-question ${s.stage === 'reveal' ? 'small' : ''}`} key={s.prompt}>{s.prompt}</div>
      {s.stage === 'question' ? (
        <div className="tv-sub">{s.unit ? <>Antwort in <b>{s.unit}</b> am Handy eintippen</> : 'Antwort am Handy eintippen'}</div>
      ) : (
        <>
          <div className="flood-shout num" style={len(`${fmtExact(s.answer)} ${s.unit ?? ''}`)}>{fmtExact(s.answer)} {s.unit}</div>
          {s.ranking.length > 0 ? <Lanes v={v} s={s} /> : <div className="tv-sub">Niemand hat geschätzt</div>}
        </>
      )}
    </>
  );
}

// ---------- Das Board ----------
function Board({ v, s }: P) {
  const cols = s.categories.length;
  if (s.stage === 'select') {
    return (
      <>
        <Top v={v} s={s}>{s.chooser ? `${s.chooser} wählt` : 'Ein Feld wird gewählt'}</Top>
        <div className="board" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {(s.cells as S[][]).map((col, ci) => [
            <div key={`h${ci}`} className="board-head">{s.categories[ci].emoji}<br />{s.categories[ci].name}</div>,
            ...col.map((c, ri) => <div key={`${ci}-${ri}`} className={`board-cell num ${c.used ? 'used' : ''}`}>{fmt(c.value)}</div>),
          ])}
        </div>
      </>
    );
  }
  if (s.stage === 'wager') {
    return (
      <>
        <Top v={v} s={s}>{s.category?.name}</Top>
        <div className="flood-shout" style={len('Doppelpack!')}>Doppelpack!</div>
        <div className="tv-sub"><b>{s.chooser}</b> setzt einen Einsatz …</div>
      </>
    );
  }
  const buzzed = s.buzzed ? byId(v, s.buzzed) : null;
  const winner = s.result?.pid ? byId(v, s.result.pid) : null;
  // The question grows out of the field that was picked.
  const origin = s.current && `${((s.current.col + 0.5) / cols) * 100}% ${((s.current.row + 1.5) / 6) * 100}%`;
  return (
    <div className="tile" key={s.prompt} style={{ transformOrigin: origin ?? undefined }}>
      <Top v={v} s={s}>{s.category?.name} <Pts n={s.wager ?? s.value ?? 0} />{s.dd && <small>Doppelpack</small>}</Top>
      <div className="tv-question">{s.prompt}</div>
      <div className="tile-foot">
        {s.stage === 'reading' && <div className="tv-sub">Gleich geht der Buzzer auf …</div>}
        {s.stage === 'open' && <div className="flood-shout" style={len('Buzzer offen!')}>Buzzer offen!</div>}
        {s.stage === 'answering' && buzzed && (
          <>
            <div className="flood-shout" style={len(`${buzzed.emoji} ${buzzed.name}`)}>{buzzed.emoji} {buzzed.name}</div>
            {s.buzzes.length > 0 && <div className="tv-sub num">{(s.buzzes as S[]).map((b) => `${byId(v, b.pid)?.name ?? '?'} ${(b.ms / 1000).toLocaleString('de-AT', { minimumFractionDigits: 3 })} s`).join(' · ')}</div>}
          </>
        )}
        {s.stage === 'answering' && !buzzed && <div className="tv-sub"><b>{s.chooser}</b> antwortet …</div>}
        {s.stage === 'reveal' && (
          <>
            <div className="flood-answer">{s.answer}</div>
            <div className="tv-sub">{winner ? <><Avatar p={winner} /> {winner.name} <Pts n={s.result.delta} signed /></> : 'Niemand hatte die Lösung.'}</div>
            {s.note && <div className="tv-sub">{s.note}</div>}
          </>
        )}
      </div>
    </div>
  );
}

// ---------- Die Million ----------
/** Right answer on the screen right now? (The server has already moved `level` up by then.) */
const justWon = (s: S) => s.stage === 'reveal' && s.correct === s.lockedChoice;

function Ladder({ s }: { s: S }) {
  const now = justWon(s) ? s.level - 1 : s.level;
  return (
    <div className="ladder num">
      {(s.ladder as number[]).map((val, i) => {
        const safe = s.safeLevels.includes(i + 1);
        const cls = [safe && 'safe', i < s.level && 'done', i === now && (justWon(s) ? 'now won' : s.stage === 'reveal' ? 'now lost' : 'now')].filter(Boolean).join(' ');
        return (
          <div key={i} className={cls}>
            <span>{i + 1}</span>
            <span className="tag">{safe && <><Shield />{i < s.level ? 'gesichert' : 'Schutzstufe'}</>}</span>
            <span>{fmt(val)}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Highest safety level reached so far, or null. */
const lastSafe = (s: S): number | null => (s.safeLevels as number[]).filter((l) => l <= s.level).pop() ?? null;

function seatResultReason(s: S): string {
  if (s.outcome.reason === 'won') return 'Alle 15 Fragen richtig';
  if (s.outcome.reason === 'quit') return s.level === 0 ? 'Ohne richtige Antwort ausgestiegen' : `Nach Frage ${s.level} ausgestiegen`;
  const safe = lastSafe(s);
  return safe ? `Falsch bei Frage ${s.level + 1}, Schutzstufe ${safe} hält` : `Falsch bei Frage ${s.level + 1}, noch vor der ersten Schutzstufe`;
}

function Million({ v, s }: P) {
  const hot = s.hot ? byId(v, s.hot) : null;
  if (s.stage === 'fastest' || s.stage === 'fastest-reveal') {
    const reveal = s.stage === 'fastest-reveal';
    return (
      <>
        <Top v={v} s={s}>{reveal && hot ? `${hot.name} kommt auf den heißen Stuhl!` : `Wer kommt auf den heißen Stuhl? ${s.seat}/${s.seatsTotal}`}</Top>
        <div className="tv-question">{s.ff?.prompt}</div>
        {reveal ? (
          <div className="ff-result">
            <ol className="ff-list">{(s.ff.solution as string[]).map((t, i) => <li key={i}><b>{i + 1}</b>{t}</li>)}</ol>
            <div className="ranking">
              {(s.ffRanking as S[]).map((r) => { const p = byId(v, r.pid); return p && (
                <div key={r.pid} className="rank-row"><Mark ok={r.correct} /><Avatar p={p} /><span>{p.name}</span><span className="num">{(r.ms / 1000).toLocaleString('de-AT', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s</span></div>
              ); })}
            </div>
          </div>
        ) : <Options options={s.ff.shown} />}
      </>
    );
  }
  if (s.stage === 'seat-result') {
    const o = s.outcome;
    const shout = o.reason === 'won' ? 'Ganz oben!' : o.reason === 'quit' ? 'Ausgestiegen' : 'Vorbei …';
    return (
      <>
        <div className="flood-shout" style={len(shout)}>{shout}</div>
        <div className="flood-tag">{byId(v, o.pid)?.name} nimmt <Pts n={o.amount} /> mit</div>
        <div className="tv-sub">{seatResultReason(s)}</div>
      </>
    );
  }
  const won = justWon(s);
  const status = s.stage === 'locked' ? `${LETTERS[s.lockedChoice]} ist eingeloggt …`
    : s.stage === 'audience' ? `Das Publikum stimmt ab … (${s.audience.voted}/${s.audience.of})`
    : s.stage === 'phone' ? `${s.friend} überlegt …` : null;
  return (
    <div className="million">
      <div className="million-main">
        <Top v={v} s={s}>{hot?.name}, Frage {won ? s.level : s.level + 1}<small>{s.category}</small></Top>
        <div className="tv-question">{s.prompt}</div>
        <Options options={s.options} dim={s.removed} locked={s.lockedChoice} correct={s.correct}
          notes={s.notes} />
        {s.stage !== 'reveal' && (
          <div className="million-foot">
            <StakesRow stakes={s.stakes} />
            {/* In the jokers' place, so nothing moves while the room holds its breath. */}
            {status ? <div className="tv-sub">{status}</div> : <div className="jokers">
              <span className={`joker ${s.jokers.fifty ? '' : 'used'}`}>50:50</span>
              <span className={`joker ${s.jokers.audience ? '' : 'used'}`}>Publikum</span>
              <span className={`joker ${s.jokers.phone ? '' : 'used'}`}>Telefon</span>
            </div>}
          </div>
        )}
        {won && s.safeLevels.includes(s.level) && <div className="milestone"><Shield /> Schutzstufe {s.level}: <Pts n={s.stakes.quit} /> sind sicher!</div>}
        {s.stage === 'reveal' && !won && <div className="flood-tag">{s.stakes.wrong > 0 ? <>Zurück auf Schutzstufe {lastSafe(s)}: <Pts n={s.stakes.wrong} /></> : 'Noch keine Schutzstufe erreicht'}</div>}
        {s.stage === 'reveal' && s.playAlongRight.length > 0 && <div className="tv-sub">Mitgeraten und richtig: {(s.playAlongRight as string[]).map((id) => { const p = byId(v, id); return p && <Avatar key={id} p={p} />; })}</div>}
      </div>
      <Ladder s={s} />
    </div>
  );
}

// ---------- Zehn auf einen Streich ----------
function Smart10({ v, s }: P) {
  const turn = (s.order as S[]).find((o) => o.pid === s.turn);
  const banked = (s.order as S[]).filter((o) => o.banked);
  return (
    <>
      <Top v={v} s={s}>
        {s.stage === 'turn' && turn ? `${turn.name} ist dran`
          : s.stage === 'turn-reveal' && s.last ? `„${s.last.given}“ ist ${s.last.correct ? 'richtig!' : 'falsch!'}`
          : 'Alles aufgedeckt'}
        <small>{s.category} {s.index + 1}/{s.count}</small>
      </Top>
      <div className="tv-question">{s.prompt}</div>
      <div className="s10" style={{ gridTemplateRows: `repeat(${Math.ceil((s.items as S[]).length / 2)}, auto)` }}>
        {(s.items as S[]).map((it, i) => {
          const p = it.by ? byId(v, it.by.pid) : null;
          const cls = it.by ? (it.by.correct ? 'right' : 'miss') : it.answer !== null ? 'late' : '';
          return (
            <div key={i} className={`s10-item ${cls}`}>
              <b className="num">{i + 1}</b>
              <span>{it.label}</span>
              <span className="ans">{it.answer ?? '?'}</span>
              {p && <Avatar p={p} size={0.8} />}
            </div>
          );
        })}
      </div>
      <div className="tv-sub">
        {s.stage === 'question-end' ? (banked.length ? <>Gesichert: {banked.map((o) => <span key={o.pid}>{o.name} <Pts n={o.banked} signed /></span>)}</> : 'Niemand hat etwas gesichert')
          : turn && turn.chips > 0 ? <>{turn.name} {turn.status === 'passed' ? 'sichert' : 'riskiert'} <Chips n={turn.chips} /></> : 'Richtig bringt einen Chip. Falsch kostet alle.'}
      </div>
    </>
  );
}

function Chips({ n }: { n: number }) {
  return <span className="coins">{Array.from({ length: n }, (_, i) => <i key={i} />)}<span className="num">{n} {n === 1 ? 'Chip' : 'Chips'}</span></span>;
}

// ---------- Ein Hinweis ist falsch ----------
function Q1({ v, s }: P) {
  const results = s.results as S[];
  const hints = s.hints as string[];
  return (
    <>
      <Top v={v} s={s}>{s.category} {s.index + 1}/{s.count} {s.stage === 'hints' && !s.allLocked && <Pts key={s.value} n={s.value} />}</Top>
      {/* All four lines are there from the start, so nothing jumps when the next hint comes. */}
      <div className="hints">
        {[0, 1, 2, 3].map((i) => hints[i] === undefined
          ? <div key={i} className="hint next"><b>{i + 1}</b></div>
          : <div key={`${i}-${hints[i]}`} className={`hint ${s.falseHint === i ? 'false' : ''}`}><b>{i + 1}</b><span>{hints[i]}</span>{i === 0 && s.stage === 'hints' && <em className="sure">stimmt</em>}{s.falseHint === i && <em>falsch</em>}</div>)}
      </div>
      <Options
        options={s.options} correct={s.correct}
        voters={s.stage === 'reveal' ? (i) => results.filter((r) => r.answer === i).map((r) => { const p = byId(v, r.pid); return p && <Avatar key={r.pid} p={p} />; }) : undefined}
      />
      <div className="tv-sub">
        {s.stage === 'reveal' ? (results.length ? results.map((r) => <span key={r.pid}>{r.name} <Pts n={r.gained} signed /></span>) : 'Niemand hat geantwortet')
          : s.allLocked ? <>Alle haben sich festgelegt. Welcher Hinweis ist falsch? <Pts n={s.bonus} signed /></> : s.shown === 1 ? 'Der erste Hinweis stimmt immer. Einer der nächsten drei ist falsch.' : 'Je früher du dich festlegst, desto mehr Punkte'}
      </div>
    </>
  );
}

// ---------- Finale ----------
function Finale({ v, s }: P) {
  if (s.stage === 'wager') {
    return (
      <>
        <Top v={v} s={s}>Die Kategorie des Finales</Top>
        <div className="flood-shout" style={len(s.category ?? '')}>{s.category}</div>
        <div className="tv-sub">Setzt eure Einsätze, geheim am Handy. Mindestens ein Drittel eurer Punkte!</div>
      </>
    );
  }
  return (
    <>
      {s.stage !== 'reveal' && <Top v={v} s={s}>{s.category}</Top>}
      <div className={`tv-question ${s.stage === 'reveal' ? 'small' : ''}`}>{s.prompt}</div>
      {s.stage === 'answer' && (s.options ? <Options options={s.options} /> : <div className="tv-sub">Antwort am Handy eintippen</div>)}
      {s.stage === 'judging' && <div className="tv-sub">Der Quizmaster prüft die Antworten …</div>}
      {s.stage === 'reveal' && (
        <>
          <div className="flood-answer">{s.answer}</div>
          <div className="ranking">
            {(s.results as S[]).map((r, i) => { const p = byId(v, r.pid); return p && (
              <div key={r.pid} className="rank-row" style={{ animationDelay: `${i * 0.6}s` }}>
                <Mark ok={r.correct} /><Avatar p={p} />
                <span>{p.name} <span className="said">„{r.text}“</span></span>
                <Pts n={r.gained} signed />
              </div>
            ); })}
          </div>
        </>
      )}
    </>
  );
}

function Mark({ ok }: { ok: boolean }) {
  return <span className={ok ? 'good' : 'bad'} role="img" aria-label={ok ? 'richtig' : 'falsch'}>{ok ? '✓' : '✗'}</span>;
}

const STAGES: Record<string, (p: P) => React.ReactNode> = { blitz: Blitz, estimate: Estimate, board: Board, million: Million, smart10: Smart10, q1: Q1, finale: Finale };

export function Stage({ v, s }: P) {
  const C = STAGES[s.kind];
  return C ? <C v={v} s={s} /> : null;
}
