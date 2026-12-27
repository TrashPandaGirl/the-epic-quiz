import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PlayerAction, PlayerControl } from '../../../shared/types.ts';
import { serverNow, useTicker } from '../socket.ts';
import { parseNumber } from '../../../shared/number.ts';
import { Notes, Countdown, LETTERS, StakesRow, fmt, fmtExact, useTimeLeft } from '../ui/bits.tsx';

/** Resolves when the server has it: whether it counted. */
type Act = (a: PlayerAction) => Promise<boolean>;
/** `deadline` is null while paused or when nothing is timed. */
type Active = Exclude<PlayerControl, { ui: 'wait' }>; // waiting is drawn in Play.tsx
type C<K extends Active['ui']> = { c: Extract<PlayerControl, { ui: K }>; act: Act; deadline: number | null };

/** An answer from the server that takes longer than this is worth a word. */
const LATE_MS = 600;
/** The bar counts down for this long before a pick counts. */
const SOON_MS = 3000;

/**
 * Picked is played: tells the server at once what is picked but not confirmed, and it counts when the time runs out.
 * `pick` is null while nothing (valid) is picked. Returns whether the server is slow to confirm that it knows.
 */
function usePick(act: Act, deadline: number | null, pick: PlayerAction | null): boolean {
  const key = JSON.stringify(pick);
  const told = useRef('null');
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (told.current === key) return;
    told.current = key;
    const t = setTimeout(() => setLate(true), LATE_MS);
    const done = () => { clearTimeout(t); setLate(false); };
    // Refused, for example during a pause: said again as soon as the clock runs.
    void act({ type: 'pick', action: pick }).then((ok) => { if (told.current !== key) return; done(); if (!ok) told.current = 'null'; });
    return done;
  }, [key, deadline]);
  return late;
}

/** Time since this control appeared on this phone, without pauses. The phone measures, so its connection costs nothing. */
function useStopwatch(running: boolean): () => number {
  const watch = useRef({ sum: 0, since: null as number | null });
  const read = () => watch.current.sum + (watch.current.since === null ? 0 : performance.now() - watch.current.since);
  useLayoutEffect(() => {
    if (!running) return;
    watch.current.since = performance.now();
    return () => { watch.current = { sum: read(), since: null }; };
  }, [running]);
  return read;
}

/**
 * The one place where every round confirms: always at the bottom of the phone, always the same three states –
 * nothing picked (`hint`), picked (big white button to make it final), final (`done`, with a tick).
 * `counts` is what the server takes when the time runs out, `late` whether it may not know that yet.
 */
function LockBar({ deadline, hint, label, sub, counts, late, onLock, done }: {
  deadline: number | null; hint: string; label?: string | null; sub?: string; counts?: string | null; late?: boolean; onLock?: () => Promise<boolean> | void; done?: string | null;
}) {
  const left = useTimeLeft(deadline)?.left ?? null;
  const soon = !!counts && left !== null && left <= SOON_MS;
  const seconds = Math.ceil((left ?? 0) / 1000);
  // What happened to the tap on this button. The tick only comes once the server has confirmed it.
  const [tap, setTap] = useState<{ label: string; arrived: boolean } | null>(null);
  const lock = async () => {
    const answer = onLock?.();
    if (!answer || !label) return;
    setTap({ label, arrived: false });
    const counted = await answer;
    setTap((t) => (t?.label !== label ? t : counted ? { label, arrived: true } : null));
  };
  const mine = tap && (!label || label === tap.label) ? tap : null;
  return (
    <div className="lockbar">
      {deadline !== null && <Countdown deadline={deadline} />}
      {done ? <div className="lock done" role="status"><b>✓ {done}</b>{sub && <small>{sub}</small>}</div>
        : mine ? <div className={`lock ${mine.arrived ? 'done' : ''}`} role="status">{mine.arrived ? <b>✓ Angekommen</b> : 'Wird gesendet …'}</div>
        : left === 0 ? <div className="lock">Zeit um!</div>
        : label ? (
          <button className={`lock ready ${soon ? 'soon' : ''}`} onClick={lock}>
            <b>{label}</b>
            <small>{late ? 'Wird noch gesendet …' : sub ?? (soon ? `In ${seconds} ${seconds === 1 ? 'Sekunde' : 'Sekunden'} zählt ${counts}` : counts && left !== null ? `Bei Zeitablauf zählt ${counts}` : 'Hier tippen zum Festlegen')}</small>
          </button>
        )
          : <div className="lock">{hint}</div>}
    </div>
  );
}

function Head({ title, prompt }: { title: string; prompt?: string }) {
  return (
    <>
      {title && <div className="phone-title">{title}</div>}
      {prompt && <div className="phone-prompt">{prompt}</div>}
    </>
  );
}

function Choice({ c, act, deadline }: C<'choice'>) {
  const [sel, setSel] = useState<number | null>(null);
  const category = c.act === 'category';
  const reaction = useStopwatch(deadline !== null);
  const submit = (i: number) => act(category ? { type: 'category', index: i } : { type: 'choose', index: i, reaction: reaction() });
  const sent = c.selected ?? null;
  // A live tap shows at once, its tick once the server has it; when the time is up, only what arrived counts.
  const [arrived, setArrived] = useState(true);
  const tapLive = async (i: number) => {
    setSel(i);
    setArrived(false);
    const counted = await submit(i);
    setArrived(true);
    if (!counted) setSel((now) => (now === i ? null : now));
  };
  const shown = c.live && !c.locked ? sel ?? sent : sent ?? (c.live ? null : sel);
  const pending = !c.live && !c.locked && sel !== null;
  const late = usePick(act, deadline, pending ? (category ? { type: 'category', index: sel } : { type: 'choose', index: sel }) : null);
  return (
    <>
      <Head title={c.title} prompt={c.prompt} />
      <div className="options">
        {c.options.map((o, i) => (
          <button key={i} className={`btn ${shown === i ? 'selected' : ''} ${sent === i ? 'sent' : ''}`} aria-pressed={shown === i} disabled={c.locked || o.disabled}
            onClick={() => (c.live ? void tapLive(i) : setSel(i))}>
            {o.label}
          </button>
        ))}
      </div>
      {c.hint && <div className="muted">{c.hint}</div>}
      {c.live
        ? <LockBar deadline={deadline} hint={shown !== null ? `${LETTERS[shown]} wird gesendet …` : c.locked ? 'Kein Tipp abgegeben' : 'Antwort antippen – zählt sofort'}
            done={shown === null || !arrived ? null : `Dein Tipp: ${LETTERS[shown]}`} sub={c.locked ? 'Gleich kommt die Auflösung' : 'Gespeichert, du kannst noch wechseln'} />
        : <LockBar deadline={deadline} hint={category ? 'Kategorie antippen' : 'Antwort antippen'}
            done={sent === null ? null : `Festgelegt: ${LETTERS[sent]}`}
            label={pending ? (category ? `${c.options[sel].label} nehmen` : `${LETTERS[sel]} festlegen`) : null}
            counts={pending ? (category ? 'deine Wahl' : LETTERS[sel]) : null} late={late} onLock={() => { if (pending) return submit(sel); }} />}
    </>
  );
}

function NumberInput({ c, act, deadline }: C<'number'>) {
  const [val, setVal] = useState('');
  const parsed = parseNumber(val);
  const unit = c.unit ? ` ${c.unit}` : '';
  const send = () => { if (parsed !== null) return act({ type: 'number', value: parsed }); };
  // Only a first guess counts unconfirmed: half-typed corrections must not replace a finished one.
  const late = usePick(act, deadline, c.submitted === null && parsed !== null ? { type: 'number', value: parsed } : null);
  const changed = parsed !== null && parsed !== c.submitted;
  return (
    <>
      <Head title={c.title} prompt={c.prompt} />
      <div className="with-unit">
        <input className="field num" inputMode="decimal" aria-label={`Deine Schätzung${c.unit ? ` in ${c.unit}` : ''}`} value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
        {c.unit && <span className="unit">{c.unit}</span>}
      </div>
      {val.trim() && parsed === null && <div className="bad">Das ist keine Zahl.</div>}
      <LockBar deadline={deadline} hint="Zahl eintippen"
        done={c.submitted !== null && !changed ? `Abgegeben: ${fmtExact(c.submitted)}${unit}` : null}
        label={changed ? `${fmtExact(parsed)}${unit} abgeben` : null}
        sub={changed ? undefined : 'Bis zur Auflösung änderbar'} counts={parsed === null ? null : `${fmtExact(c.submitted ?? parsed)}${unit}`} late={late} onLock={send} />
    </>
  );
}

function TextInput({ c, act, deadline }: C<'text'>) {
  const [val, setVal] = useState(c.submitted ?? '');
  const text = val.trim();
  const send = () => { if (text) return act({ type: 'text', value: text }); };
  const late = usePick(act, deadline, c.submitted === null && text ? { type: 'text', value: text } : null);
  const changed = text !== '' && text !== c.submitted;
  return (
    <>
      <Head title={c.title} prompt={c.prompt} />
      <input className="field" placeholder="Deine Antwort" aria-label="Deine Antwort" value={val} maxLength={120} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
      <LockBar deadline={deadline} hint="Antwort eintippen"
        done={c.submitted !== null && !changed ? `Abgegeben: „${c.submitted}“` : null}
        label={changed ? 'Antwort abgeben' : null}
        sub={changed ? undefined : 'Änderbar bis zum Ende'} counts={text ? `„${c.submitted ?? text}“` : null} late={late} onLock={send} />
    </>
  );
}

function Wager({ c, act, deadline }: C<'wager'>) {
  const half = Math.max(c.min, Math.round(c.max / 2));
  const step = Math.max(1, Math.round((c.max - c.min) / 100));
  const [val, setVal] = useState(half);
  const [touched, setTouched] = useState(false);
  const set = (n: number) => { setVal(n); setTouched(true); };
  const send = () => act({ type: 'wager', value: val });
  const late = usePick(act, deadline, touched && c.submitted === null ? { type: 'wager', value: val } : null); // never bet points nobody chose
  if (c.submitted !== null) return <><Head title={c.title} /><div className="phone-wait">Gleich kommt die Frage.</div><LockBar deadline={deadline} hint="" done={`Einsatz: ${fmt(c.submitted)}`} /></>;
  return (
    <>
      <Head title={c.title} prompt={c.text} />
      <div className="wager-sum pts num">{fmt(val)}</div>
      <input type="range" min={c.min} max={c.max} step={step} value={val} onChange={(e) => { const n = Number(e.target.value); set(n + step > c.max ? c.max : n); /* the last step is all-in */ }} aria-label="Einsatz" />
      <div className="row">
        <button className="btn small" onClick={() => set(c.min)}>{c.min > 0 ? 'Minimum' : '0'}</button>
        <button className="btn small" onClick={() => set(half)}>Hälfte</button>
        <button className="btn small" onClick={() => set(c.max)}>{c.limited ? 'Maximum' : 'Alles'}</button>
      </div>
      <LockBar deadline={deadline} hint="" label={`${fmt(val)} setzen`} counts={`der Einsatz ${fmt(touched ? val : c.untouched)}`} late={late} onLock={send} />
    </>
  );
}

/** A false start locks the buzzer for a moment, even if it has opened meanwhile. */
export function buzzerState(c: Extract<PlayerControl, { ui: 'buzzer' }>) {
  return c.state === 'ready' && c.lockedUntil && serverNow() < c.lockedUntil ? 'locked' : c.state;
}

function Buzzer({ c, act }: C<'buzzer'>) {
  const locked = !!c.lockedUntil && serverNow() < c.lockedUntil;
  useTicker(locked, 100);
  const state = buzzerState(c);
  const [early, setEarly] = useState(false); // the server's word on it may only come together with green
  useEffect(() => { if (c.state !== 'waiting') setEarly(false); }, [c.state]);
  const label = state === 'ready' ? 'BUZZ!' : state === 'waiting' ? (early ? 'Fehlstart! Kurz gesperrt …' : c.text ?? 'Warte …') : state === 'won' ? c.text ?? 'Du bist dran!' : (locked && c.state === 'ready' ? 'Fehlstart …' : c.text ?? '—');
  // Reaction is measured here from the moment this phone shows green, so Wi-Fi delay doesn't count.
  const greenAt = useRef<number | null>(null);
  useLayoutEffect(() => { greenAt.current = c.state === 'ready' ? performance.now() : null; }, [c.state]);
  const press = () => {
    if (c.state === 'ready' || c.state === 'waiting') {
      if (c.state === 'waiting') setEarly(true);
      void act({ type: 'buzz', reaction: greenAt.current === null ? null : performance.now() - greenAt.current });
      navigator.vibrate?.(60);
    }
  };
  return (
    <>
      <Head title={c.title} />
      <button className={`buzzer ${state}`} onPointerDown={press} disabled={c.state === 'out' || c.state === 'locked' || c.state === 'won'}>{label}</button>
    </>
  );
}

function Order({ c, act, deadline }: C<'order'>) {
  const [picked, setPicked] = useState<number[]>([]);
  const complete = picked.length === 4;
  const reaction = useStopwatch(deadline !== null);
  const send = () => act({ type: 'order', order: picked, reaction: reaction() });
  const late = usePick(act, deadline, complete && !c.submitted ? { type: 'order', order: picked } : null); // without a time: unconfirmed is never quick
  if (c.submitted) return <><Head title={c.title} /><div className="phone-wait">Die Auflösung kommt am Fernseher.</div><LockBar deadline={deadline} hint="" done="Reihenfolge abgegeben" /></>;
  const toggle = (i: number) => setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]));
  return (
    <>
      <Head title={c.title} prompt={c.prompt} />
      <div className="muted">Tippe in der richtigen Reihenfolge:</div>
      <div className="order-list">
        {c.items.map((t, i) => {
          const pos = picked.indexOf(i);
          return (
            <button key={i} className="order-item" onClick={() => toggle(i)}>
              <span className={`pos ${pos < 0 ? 'empty' : ''}`}>{pos < 0 ? LETTERS[i] : pos + 1}</span>{t}
            </button>
          );
        })}
      </div>
      <button className="btn small" disabled={picked.length === 0} onClick={() => setPicked([])}>Zurücksetzen</button>
      <LockBar deadline={deadline} hint={`Noch ${4 - picked.length} antippen`} label={complete ? 'Reihenfolge abgeben' : null} counts="deine Reihenfolge" late={late} onLock={send} />
    </>
  );
}

function MiniBoard({ c, act, deadline }: C<'board'>) {
  const [sel, setSel] = useState<{ col: number; row: number } | null>(null);
  const send = () => { if (sel) return act({ type: 'cell', ...sel }); };
  const late = usePick(act, deadline, sel && { type: 'cell', ...sel });
  const cols = c.categories.length;
  return (
    <>
      <Head title={c.title} />
      <div className="mini-board" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
        {c.categories.map((k) => <div key={k} className="h">{k}</div>)}
        {c.cells[0]?.map((_, row) => c.cells.map((col, ci) => {
          const on = sel?.col === ci && sel.row === row;
          return (
            <button key={`${ci}-${row}`} disabled={col[row].used} aria-pressed={on} aria-label={`${c.categories[ci]} ${fmt(col[row].value)}`} onClick={() => setSel({ col: ci, row })} className={`num ${on ? 'selected' : ''}`}>
              {col[row].used ? '' : fmt(col[row].value)}
            </button>
          );
        }))}
      </div>
      <LockBar deadline={deadline} hint="Feld antippen" label={sel && `${c.categories[sel.col]} · ${fmt(c.cells[sel.col][sel.row].value)}`} counts="deine Wahl" late={late} onLock={send} />
    </>
  );
}

function HotSeat({ c, act, deadline }: C<'hotseat'>) {
  const [picked, setSel] = useState<number | null>(null);
  const [phone, setPhone] = useState(false);
  const [quit, setQuit] = useState(false);
  const busy = !!c.busy || c.locked !== null;
  const sel = picked !== null && !c.options[picked].disabled ? picked : null; // 50:50 may have removed the pick
  return (
    <>
      <Head title={c.title} prompt={c.prompt} />
      <div className="options">
        {c.options.map((o, i) => (
          <button key={i} className={`btn ${(c.locked ?? sel) === i ? 'selected' : ''} ${c.locked === i ? 'sent' : ''} ${o.note ? 'noted' : ''}`} aria-pressed={(c.locked ?? sel) === i} disabled={busy || o.disabled} onClick={() => { setSel(i); setQuit(false); }}>
            <span>{o.label}</span>{o.note && <Notes note={o.note} />}
          </button>
        ))}
      </div>
      {!busy && (
        <>
          <div className="row">
            <button className="btn small" disabled={!c.jokers.fifty} onClick={() => act({ type: 'joker', joker: 'fifty' })}>50:50</button>
            <button className="btn small" disabled={!c.jokers.audience} onClick={() => act({ type: 'joker', joker: 'audience' })}>👥 Publikum</button>
            <button className="btn small" disabled={!c.jokers.phone} aria-expanded={phone} onClick={() => setPhone(!phone)}>📞 Telefon</button>
          </div>
          {phone && c.jokers.phone && (
            <div className="options">
              {c.friends.map((f) => <button key={f.id} className="btn" onClick={() => { setPhone(false); act({ type: 'joker', joker: 'phone', friend: f.id }); }}>📞 {f.name} anrufen</button>)}
            </div>
          )}
          <StakesRow stakes={c.stakes} quitting={quit} onQuit={() => { setQuit(!quit); setSel(null); }} />
        </>
      )}
      {/* The one exception to `usePick`: running out of time leaves with the bank, which beats an unconfirmed risk. */}
      <LockBar deadline={deadline} hint={c.busy ?? (deadline !== null ? `Antwort antippen. Zeit um = Ausstieg mit ${fmt(c.stakes.quit)}` : 'Antwort antippen')}
        done={c.locked !== null && !c.busy ? `Eingeloggt: ${LETTERS[c.locked]}` : null}
        label={busy ? null : quit ? `Mit ${fmt(c.stakes.quit)} aussteigen` : sel !== null ? `${LETTERS[sel]} endgültig einloggen` : null}
        sub={c.locked !== null ? 'Gleich kommt die Auflösung' : quit || deadline === null ? 'Hier tippen zum Bestätigen' : `Sonst steigst du bei Zeitablauf mit ${fmt(c.stakes.quit)} aus`}
        onLock={() => { if (quit) return act({ type: 'quit' }); if (sel !== null) return act({ type: 'lock', index: sel }); }} />
    </>
  );
}

function Smart10({ c, act, deadline }: C<'smart10'>) {
  const [item, setItem] = useState<number | null>(null);
  const [answer, setAnswer] = useState<boolean | string | null>(null);
  const [num, setNum] = useState('');
  const [pass, setPass] = useState(false);
  const reset = () => { setItem(null); setAnswer(null); setNum(''); setPass(false); };
  useEffect(() => { if (!c.myTurn) reset(); }, [c.myTurn]);
  const choose = (i: number) => { reset(); setItem(i); };
  const value = c.answerKind === 'number' ? parseNumber(num) : answer;
  const ready = c.myTurn && item !== null && value !== null;
  const said = typeof value === 'boolean' ? (value ? 'Ja' : 'Nein') : typeof value === 'number' ? fmtExact(value) : value;
  const late = usePick(act, deadline, ready && !pass ? { type: 'smart10', item, answer: value } : null);
  const option = (v: boolean | string, label: string) => <button key={label} className={`btn ${answer === v ? 'selected' : ''}`} aria-pressed={answer === v} onClick={() => setAnswer(v)}>{label}</button>;
  const send = () => {
    const answer = pass ? act({ type: 'pass' }) : ready ? act({ type: 'smart10', item, answer: value }) : undefined;
    reset();
    return answer;
  };
  return (
    <>
      <Head title={c.title} prompt={c.prompt} />
      <div className="row" style={{ alignItems: 'center' }}><b>{c.status}</b><b style={{ flex: 'none' }}>{c.chips} {c.chips === 1 ? 'Chip' : 'Chips'}</b></div>
      <div className="s10-pick">
        {c.items.map((it, i) => (
          <button key={i} className={`btn ${item === i ? 'selected' : ''} ${it.open ? 'open' : ''}`} aria-pressed={item === i} disabled={!c.myTurn || it.open} onClick={() => choose(i)}>{it.label}</button>
        ))}
      </div>
      {c.canPass && <button className={`btn block ${pass ? 'selected' : ''}`} aria-pressed={pass} onClick={() => { reset(); setPass(true); }}>Passen – {c.chips} {c.chips === 1 ? 'Chip' : 'Chips'} sichern</button>}
      {c.myTurn && (
        <div className="lockstack">
          {item !== null && (
            <div className="card" style={{ display: 'grid', gap: 10 }}>
              <b>{c.items[item].label}</b>
              {c.answerKind === 'bool' && <div className="row">{option(true, 'Ja / Stimmt')}{option(false, 'Nein')}</div>}
              {c.answerKind === 'choice' && <div className="s10-pick">{c.choices.map((ch) => option(ch, ch))}</div>}
              {c.answerKind === 'number' && <input className="field num" inputMode="decimal" aria-label="Deine Zahl" value={num} onChange={(e) => setNum(e.target.value)} />}
            </div>
          )}
          <LockBar deadline={deadline} hint={item === null ? 'Feld antippen. Zeit um = Passen' : 'Jetzt antworten. Zeit um = Passen'}
            label={pass ? `Passen, ${c.chips} ${c.chips === 1 ? 'Chip' : 'Chips'} sichern` : ready ? `${said} festlegen` : null} sub={pass ? 'Hier tippen zum Bestätigen' : undefined} counts={ready ? String(said) : null} late={late} onLock={send} />
        </div>
      )}
    </>
  );
}

function Q1({ c, act, deadline }: C<'q1'>) {
  const [answer, setAnswer] = useState<number | null>(null);
  const [draftHint, setDraftHint] = useState<number | null>(null);
  // Confirmed, but the screen that says so is still waiting for its moment (the next hint).
  const [taken, setTaken] = useState<{ answer: number; falseHint: number | null } | null>(null);
  const sent = c.submitted ?? taken;
  // The answer is locked in once; the false hint can be marked or changed until the reveal.
  const falseHint = sent ? sent.falseHint : draftHint;
  const mark = (i: number) => { const hint = falseHint === i ? null : i; if (!sent) { setDraftHint(hint); return; } if (taken) setTaken({ ...taken, falseHint: hint }); void act({ type: 'falseHint', hint }); };
  const send = async () => {
    if (answer === null) return false;
    const counted = await act({ type: 'q1', answer, falseHint: draftHint, shown: c.hints.length });
    if (counted) setTaken({ answer, falseHint: draftHint });
    return counted;
  };
  const late = usePick(act, deadline, answer !== null && !sent ? { type: 'q1', answer, falseHint: draftHint } : null);
  return (
    <>
      <Head title={c.title} />
      <div className="phone-label">{sent ? `Welcher Hinweis ist falsch? +${fmt(c.bonus)} Bonus` : `Hinweis 2, 3 oder 4 ist falsch (Bonus +${fmt(c.bonus)})`}</div>
      <div className="options">
        {c.hints.map((h, i) => i === 0 ? <div key={i} className="sure-hint"><b>1</b>{h}<em role="img" aria-label="stimmt">✓</em></div> : <button key={i} className={`btn small ${falseHint === i ? 'selected' : ''}`} aria-pressed={falseHint === i} onClick={() => mark(i)}><b>{i + 1}</b>{h}{falseHint === i && <em>falsch</em>}</button>)}
      </div>
      {!sent && (
        <>
          <div className="phone-label">Was wird gesucht?</div>
          <div className="options pair">
            {c.options.map((o, i) => <button key={i} className={`btn ${answer === i ? 'selected' : ''}`} aria-pressed={answer === i} onClick={() => setAnswer(i)}>{LETTERS[i]}  {o}</button>)}
          </div>
        </>
      )}
      {sent && !c.last && <div className="muted">Weitere Hinweise kommen noch.</div>}
      <LockBar deadline={deadline} hint={`Antwort antippen · jetzt ${fmt(c.value)} Punkte`}
        done={sent && `Festgelegt: ${c.options[sent.answer]}`}
        counts={answer !== null && c.last ? LETTERS[answer] : null} late={late}
        label={answer !== null ? `${LETTERS[answer]} festlegen für ${fmt(c.value)}` : null}
        sub={!sent ? (c.last || answer === null ? undefined : `Sonst zählt ${LETTERS[answer]} erst am Ende für weniger`) : falseHint === null ? (c.hints.length > 1 ? 'Tipp oben noch den falschen Hinweis an' : 'Gleich kommt der nächste Hinweis') : `Falsch ist Hinweis ${falseHint + 1}, du kannst noch wechseln`} onLock={send} />
    </>
  );
}

export function Control({ c, act: send, deadline }: { c: Active; act: Act; deadline: number | null }) {
  // The server waits for taps that are still on their way; new ones do not count any more.
  const act: Act = (a) => (deadline !== null && serverNow() >= deadline ? Promise.resolve(false) : send(a));
  switch (c.ui) {
    case 'choice': return <Choice c={c} act={act} deadline={deadline} />;
    case 'number': return <NumberInput c={c} act={act} deadline={deadline} />;
    case 'text': return <TextInput c={c} act={act} deadline={deadline} />;
    case 'wager': return <Wager c={c} act={act} deadline={deadline} />;
    case 'buzzer': return <Buzzer c={c} act={act} deadline={deadline} />;
    case 'order': return <Order c={c} act={act} deadline={deadline} />;
    case 'board': return <MiniBoard c={c} act={act} deadline={deadline} />;
    case 'hotseat': return <HotSeat c={c} act={act} deadline={deadline} />;
    case 'smart10': return <Smart10 c={c} act={act} deadline={deadline} />;
    case 'q1': return <Q1 c={c} act={act} deadline={deadline} />;
  }
}

/** Key that changes whenever a control is "new", so local selections reset between questions. */
export function controlKey(c: Active): string {
  return [c.ui, c.title, 'prompt' in c ? c.prompt : '', 'hints' in c ? c.options.join() : ''].join('|');
}
