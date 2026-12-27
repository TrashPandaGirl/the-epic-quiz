import { useRef, useState } from 'react';
import { parseNumber } from '../../../shared/number.ts';
import type { Difficulty, OwnQuestion, OwnReply, OwnRequest } from '../../../shared/types.ts';
import { fmtExact } from '../ui/bits.tsx';

type Kind = 'mc' | 'estimate' | 'order' | 'q1';
const KINDS: { id: Kind; label: string; help: string }[] = [
  { id: 'mc', label: 'Auswahl', help: 'Kommt bei Tempo, am Board, bei der Million und im Finale.' },
  { id: 'estimate', label: 'Schätzen', help: 'Die Antwort ist eine Zahl. Kommt bei Näher dran.' },
  { id: 'order', label: 'Reihenfolge', help: 'Vier Dinge in der richtigen Reihenfolge. Kommt als Auswahlfrage bei der Million.' },
  { id: 'q1', label: 'Falscher Hinweis', help: 'Vier Hinweise von schwer nach leicht, einer davon stimmt nicht.' },
];
const DIFFICULTIES: { id: Difficulty; label: string }[] = [{ id: 1, label: 'Sehr leicht' }, { id: 2, label: 'Leicht' }, { id: 3, label: 'Mittel' }, { id: 4, label: 'Schwer' }, { id: 5, label: 'Sehr schwer' }];

/** Every field of the form, whatever the kind: switching the kind loses nothing. */
interface Draft { kind: Kind; difficulty: Difficulty; prompt: string; answer: string; unit: string; note: string; wrong: string[]; items: string[]; hints: string[]; falseHint: number }
const EMPTY: Draft = { kind: 'mc', difficulty: 2, prompt: '', answer: '', unit: '', note: '', wrong: ['', '', ''], items: ['', '', '', ''], hints: ['', '', '', ''], falseHint: 2 };

function toQuestion(d: Draft): Record<string, unknown> {
  const base = { type: d.kind, difficulty: d.difficulty };
  switch (d.kind) {
    case 'mc': return { ...base, prompt: d.prompt, answer: d.answer, wrong: d.wrong, ...(d.note.trim() && { note: d.note }) };
    case 'estimate': return { ...base, prompt: d.prompt, answer: parseNumber(d.answer), unit: d.unit };
    case 'order': return { ...base, prompt: d.prompt, items: d.items };
    case 'q1': return { ...base, answer: d.answer, hints: d.hints, falseHint: d.falseHint, wrong: d.wrong };
  }
}

function toDraft(q: OwnQuestion): Draft | null {
  const base = { ...EMPTY, difficulty: q.difficulty };
  switch (q.type) {
    case 'mc': return { ...base, kind: 'mc', prompt: q.prompt, answer: q.answer, wrong: q.wrong, note: q.note ?? '' };
    case 'estimate': return { ...base, kind: 'estimate', prompt: q.prompt, answer: String(q.answer).replace('.', ','), unit: q.unit };
    case 'order': return { ...base, kind: 'order', prompt: q.prompt, items: q.items };
    case 'q1': return { ...base, kind: 'q1', answer: q.answer, hints: q.hints, falseHint: q.falseHint, wrong: q.wrong };
    default: return null; // written by hand
  }
}

const heading = (q: OwnQuestion) => (q.type === 'q1' ? `Rätsel: ${q.answer}` : q.prompt);
function solution(q: OwnQuestion): string {
  switch (q.type) {
    case 'mc': return `${q.answer} (falsch: ${q.wrong.join(', ')})`;
    case 'estimate': return `${fmtExact(q.answer)} ${q.unit}`.trim();
    case 'order': return q.items.join(' → ');
    case 'q1': return `Falsch ist: ${q.hints[q.falseHint]}`;
    default: return '';
  }
}

/** Own questions without files and restarts. The list shows the answers, so it stays closed until somebody wants it. */
export function OwnQuestions({ total, own }: { total: number; own: (r: OwnRequest) => Promise<OwnReply> }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [list, setList] = useState<OwnQuestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);

  const ask = async (r: OwnRequest, done: string): Promise<boolean> => {
    setBusy(true);
    const reply = await own(r);
    setBusy(false);
    setMessage(reply.ok ? done ? { ok: true, text: done } : null : { ok: false, text: reply.problem ?? 'Das hat nicht geklappt.' });
    if (reply.ok && (r.op === 'list' || list)) setList(reply.questions);
    return reply.ok;
  };
  const toTop = () => form.current?.querySelector<HTMLInputElement>('input')?.focus();
  const reset = () => { setEditing(null); setD({ ...EMPTY, kind: d.kind, difficulty: d.difficulty }); toTop(); };
  const save = async () => {
    if (d.kind === 'estimate' && parseNumber(d.answer) === null) { setMessage({ ok: false, text: 'Die Antwort muss eine Zahl sein.' }); return; }
    if (await ask({ op: 'save', question: toQuestion(d), ...(editing && { replace: editing }) }, editing ? 'Geändert.' : 'Gespeichert. Gleich die nächste?')) reset();
  };

  const text = (key: 'prompt' | 'answer' | 'unit' | 'note', label: string, opts: { max: number; optional?: boolean; hint?: string; numeric?: boolean }) => (
    <label>{label}<input className="field" required={!opts.optional} maxLength={opts.max} placeholder={opts.hint} inputMode={opts.numeric ? 'decimal' : undefined} value={d[key]} onChange={(e) => setD({ ...d, [key]: e.target.value })} /></label>
  );
  const texts = (key: 'wrong' | 'items' | 'hints', label: (i: number) => string, max: number) => d[key].map((v, i) => (
    <label key={`${key}${i}`}>{label(i)}<input className="field" required maxLength={max} value={v} onChange={(e) => setD({ ...d, [key]: d[key].map((x, k) => (k === i ? e.target.value : x)) })} /></label>
  ));

  if (!open) {
    return (
      <section className="card own">
        <h2>Eigene Fragen</h2>
        <p className="muted">{total > 0 ? total === 1 ? 'Eine eigene Frage ist im Spiel.' : `${total} eigene Fragen sind im Spiel.` : 'Fragen über eure Runde, die Familie, die Firma. Sie sind sofort im Spiel.'}</p>
        <button className="btn" onClick={() => setOpen(true)}>Frage schreiben</button>
      </section>
    );
  }
  const kind = KINDS.find((k) => k.id === d.kind)!;
  return (
    <section className="card own">
      <h2>{editing ? 'Frage ändern' : 'Eigene Frage schreiben'}</h2>
      <div className="seg">{KINDS.map((k) => <button key={k.id} className={`btn small ${d.kind === k.id ? 'selected' : ''}`} aria-pressed={d.kind === k.id} onClick={() => setD({ ...d, kind: k.id })}>{k.label}</button>)}</div>
      <p className="muted">{kind.help}</p>
      <form ref={form} onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}>
        {d.kind !== 'q1' && text('prompt', d.kind === 'order' ? 'Aufgabe' : 'Frage', { max: 200, hint: d.kind === 'order' ? 'Wer ist am längsten dabei? Längste Zeit zuerst.' : undefined })}
        {d.kind === 'q1' && texts('hints', (i) => `Hinweis ${i + 1}${i === 0 ? ' (stimmt immer)' : ''}`, 120)}
        {d.kind === 'q1' && (
          <div className="own-pick"><span>Welcher Hinweis ist falsch?</span>
            <div className="seg">{[1, 2, 3].map((i) => <button type="button" key={i} className={`btn small ${d.falseHint === i ? 'selected' : ''}`} aria-pressed={d.falseHint === i} onClick={() => setD({ ...d, falseHint: i })}>Hinweis {i + 1}</button>)}</div>
          </div>
        )}
        {d.kind !== 'order' && text('answer', d.kind === 'estimate' ? 'Richtige Zahl' : 'Richtige Antwort', { max: 60, numeric: d.kind === 'estimate' })}
        {d.kind === 'estimate' && text('unit', 'Einheit (darf fehlen)', { max: 20, optional: true, hint: 'km' })}
        {(d.kind === 'mc' || d.kind === 'q1') && texts('wrong', (i) => `Falsche Antwort ${i + 1}`, 60)}
        {d.kind === 'order' && texts('items', (i) => `${i + 1}.`, 60)}
        {d.kind === 'mc' && text('note', 'Satz zur Auflösung (darf fehlen)', { max: 200, optional: true })}
        {d.kind === 'mc' && (
          <div className="own-pick"><span>Schwierigkeit</span>
            <div className="seg">{DIFFICULTIES.map((x) => <button type="button" key={x.id} className={`btn small ${d.difficulty === x.id ? 'selected' : ''}`} aria-pressed={d.difficulty === x.id} onClick={() => setD({ ...d, difficulty: x.id })}>{x.label}</button>)}</div>
          </div>
        )}
        {message && <div className={message.ok ? 'good' : 'bad'} role="status">{message.text}</div>}
        <div className="seg">
          <button type="submit" className="btn main" disabled={busy}>{editing ? 'Änderung speichern' : 'Frage speichern'}</button>
          <button type="button" className="btn" onClick={() => { setMessage(null); if (editing) reset(); else setOpen(false); }}>{editing ? 'Abbrechen' : 'Schließen'}</button>
        </div>
      </form>
      <button className="btn small quiet" aria-expanded={!!list} onClick={() => { if (list) setList(null); else void ask({ op: 'list' }, ''); }}>{list ? 'Liste ausblenden' : 'Geschriebene Fragen zeigen (mit Lösungen)'}</button>
      {list && (list.length === 0 ? <p className="muted">Hier wurde noch keine geschrieben.</p> : (
        <ul className="own-list">
          {list.map((q) => {
            const draft = toDraft(q);
            return (
              <li key={q.id} className={editing === q.id ? 'now' : ''}>
                <div><b>{heading(q)}</b><span className="muted">{solution(q)}</span></div>
                {draft && <button className="btn small" disabled={busy} onClick={() => { setD(draft); setEditing(q.id); setMessage(null); toTop(); }} aria-label={`„${heading(q)}“ ändern`}>✏️</button>}
                <button className="btn small" disabled={busy} onClick={() => { if (confirm(`Frage „${heading(q)}“ löschen?`)) void ask({ op: 'remove', id: q.id }, 'Gelöscht.').then((ok) => { if (ok && editing === q.id) reset(); }); }} aria-label={`„${heading(q)}“ löschen`}>✕</button>
              </li>
            );
          })}
        </ul>
      ))}
    </section>
  );
}
