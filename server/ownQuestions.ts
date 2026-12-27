import fs from 'node:fs';
import path from 'node:path';
import type { OwnQuestion } from '../shared/types.ts';
import { parseOwn } from './questions.ts';

/** The one file the panel writes to. Files made by hand stay as they are. */
export const PANEL_FILE = 'aus-dem-panel.json';
const HEAD = { category: 'Eigene Fragen', emoji: '⭐' };
const MAX_TEXT = 300;
const MAX_QUESTIONS = 1000;

type Entry = Record<string, unknown>;

const tidy = (v: unknown): unknown => (typeof v === 'string' ? v.trim() : Array.isArray(v) ? v.map(tidy) : v);
const texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(texts) : []);
const twice = (list: string[]) => new Set(list.map((x) => x.toLowerCase())).size < list.length;

/** Own questions written in the panel. Throws an Error with a German message if something is wrong; then nothing was changed. */
export class PanelQuestions {
  private readonly file: string;
  constructor(dir: string) { this.file = path.join(dir, PANEL_FILE); }

  private read(): { head: Entry; entries: Entry[] } {
    if (!fs.existsSync(this.file)) return { head: HEAD, entries: [] };
    try {
      const { questions, ...head } = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
      if (Array.isArray(questions)) return { head, entries: questions };
    } catch { /* said below: never write over what somebody may still want to repair */ }
    throw new Error(`Die Datei eigene-fragen/${PANEL_FILE} ist beschädigt. Bitte reparieren oder umbenennen.`);
  }

  private write(head: Entry, entries: Entry[]) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const text = JSON.stringify({ ...head, questions: entries }, null, 2) + '\n';
    fs.writeFileSync(this.file + '.tmp', text);
    try { fs.renameSync(this.file + '.tmp', this.file); } catch { fs.writeFileSync(this.file, text); fs.rmSync(this.file + '.tmp', { force: true }); }
  }

  /** Newest first. Entries the game cannot read are left out. */
  list(): OwnQuestion[] {
    return this.read().entries.flatMap((e) => { const r = parseOwn(e, PANEL_FILE); return 'data' in r ? [r.data as OwnQuestion] : []; }).reverse();
  }

  /** Adds a question, or puts it in the place of the one with the id `replace`. */
  save(raw: unknown, replace?: string) {
    const entry = raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'id').map(([k, v]) => [k, tidy(v)])) : raw;
    if (texts(entry).some((t) => t.length > MAX_TEXT)) throw new Error(`Bitte kürzer: höchstens ${MAX_TEXT} Zeichen pro Feld.`);
    const r = parseOwn(entry, PANEL_FILE);
    if ('problem' in r) throw new Error(r.problem);
    const { id, ...q } = r.data as OwnQuestion;
    if ((q.type === 'mc' || q.type === 'q1') && twice([q.answer, ...q.wrong])) throw new Error('Zwei Antworten sind gleich.');
    if (q.type === 'order' && twice(q.items)) throw new Error('Zwei Einträge sind gleich.');
    const { head, entries } = this.read();
    const ids = entries.map((e) => this.idOf(e));
    const at = replace === undefined ? -1 : ids.indexOf(replace);
    if (replace !== undefined && at < 0) throw new Error('Diese Frage gibt es nicht mehr.');
    if (ids.some((x, i) => x === id && i !== at)) throw new Error('Diese Frage gibt es schon.');
    if (at < 0 && entries.length >= MAX_QUESTIONS) throw new Error(`Mehr als ${MAX_QUESTIONS} Fragen passen hier nicht hinein.`);
    this.write(head, at < 0 ? [...entries, q as Entry] : entries.map((e, i) => (i === at ? (q as Entry) : e)));
  }

  remove(id: string) {
    const { head, entries } = this.read();
    const rest = entries.filter((e) => this.idOf(e) !== id);
    if (rest.length === entries.length) throw new Error('Diese Frage gibt es nicht mehr.');
    this.write(head, rest);
  }

  private idOf(e: Entry): string | undefined {
    const r = parseOwn(e, PANEL_FILE);
    return 'data' in r ? r.data.id : undefined;
  }
}
