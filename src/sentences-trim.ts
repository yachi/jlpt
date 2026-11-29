/**
 * The phone's sentence corpus: data/sentences.json cut to a few sentences per
 * word, built at app build time (app/vite.config.ts) rather than checked in.
 * Lives in the core, not tools/, because the app build imports it;
 * tools/trim_sentences.ts prints its numbers.
 *
 * Why the app cannot ship the whole corpus: sql.js holds the database in
 * memory and the app rewrites the WHOLE study.db after every answer (on
 * Android as base64 through the Capacitor bridge). The full 43k sentences take
 * study.db from 0.6 MB to 15.7 MB, so every answer would push ~21 MB of base64
 * across the bridge. Measurements behind the cap are in app/README.md.
 *
 * Which sentences survive, per target word (CAP in all):
 *  1. its ROTATION shortest, in pickSentence()'s own order (n_items, id).
 *     That is exactly the rotation a learner who knows every word is served,
 *     so the trim changes nothing for them.
 *  2. then those whose OTHER words come earliest in introduction order. A
 *     sentence is only eligible once every other word is known by ear, so
 *     early in study the binding constraint is not length but "are the
 *     context words ones the learner has met yet". Shortest-only at the same
 *     size lost a third of day-30 coverage (25.3% vs 46.3%) for that reason.
 *
 * Introduction order is item id: nextQuestion() introduces N5 before N4 and
 * then by item id, and seedFrom() inserts all N5 rows before N4, so on the
 * fresh-seed bank the corpus is pinned to (sentences-bank.json) id order IS
 * that order.
 *
 * Rows are copied unchanged (same ids, items, ambiguous) minus `enId`, which
 * nothing imports; src/sentences-trim.test.ts asserts the result is a row-exact
 * subset of sentences.json, so the hand-verified mapping in
 * src/sentences.test.ts holds for every sentence the phone gets.
 */
import { ROTATION, type CorpusSentence } from "./sentences";

export interface FullSentence {
  id: number; ja: string; en: string; enId?: number; author: string | null;
  items: number[]; ambiguous: number[];
}
/** What the app imports: importSentencesFrom()'s own row type. */
export type TrimmedSentence = CorpusSentence;

/**
 * Sentences kept per target word: ROTATION shortest + as many again by
 * earliest context. Measured with tools/simulate_gate.ts (90% accuracy):
 * this matches the full corpus's coverage at every checkpoint to day 120 at
 * a fifth of the sentences; see app/README.md.
 */
export const APP_SENTENCE_CAP = 2 * ROTATION;

const size = (s: FullSentence) => s.items.length + s.ambiguous.length;

/** pickSentence()'s order: fewest bank words first, then Tatoeba id. */
const shorter = (a: FullSentence, b: FullSentence) => size(a) - size(b) || a.id - b.id;

/** The latest-introduced word in `s` other than `target` (-1 when none). */
function latestContext(s: FullSentence, target: number): number {
  let m = -1;
  for (const i of s.items) if (i !== target && i > m) m = i;
  for (const i of s.ambiguous) if (i !== target && i > m) m = i;
  return m;
}

/**
 * Keep each word's sentences as described above. Ambiguous occurrences never
 * make a word a target (pickSentence filters ambiguous = 0). A kept sentence
 * stays whole, with every link, so it still serves as context for the others.
 * Output keeps the corpus's own order, so it is deterministic.
 */
export function trimCorpus(corpus: readonly FullSentence[], cap = APP_SENTENCE_CAP): TrimmedSentence[] {
  const byTarget = new Map<number, FullSentence[]>();
  for (const s of corpus) {
    for (const i of s.items) {
      let a = byTarget.get(i);
      if (!a) byTarget.set(i, (a = []));
      a.push(s);
    }
  }
  const keep = new Set<number>();
  for (const [target, list] of byTarget) {
    const mine = new Set(list.slice().sort(shorter).slice(0, Math.min(ROTATION, cap)).map((s) => s.id));
    const early = list.slice().sort((a, b) => latestContext(a, target) - latestContext(b, target) || shorter(a, b));
    for (const s of early) {
      if (mine.size >= cap) break;
      mine.add(s.id);
    }
    for (const id of mine) keep.add(id);
  }
  return corpus.filter((s) => keep.has(s.id)).map(({ enId: _enId, ...rest }) => rest);
}
