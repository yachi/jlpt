/**
 * Print the size of the phone's trimmed sentence corpus at a given cap, and
 * optionally write it out (e.g. to feed tools/simulate_gate.ts):
 *
 *   bun tools/trim_sentences.ts [cap] [out.json]
 *   bun tools/simulate_gate.ts out.json 120
 *
 * The trim itself is src/sentences-trim.ts, which the app build runs; this
 * only reports on it.
 */
import { trimCorpus, APP_SENTENCE_CAP, type FullSentence } from "../src/sentences-trim";

const cap = Number(Bun.argv[2] ?? APP_SENTENCE_CAP);
const out = Bun.argv[3];
const corpus: FullSentence[] = await Bun.file(new URL("../data/sentences.json", import.meta.url)).json();
const trimmed = trimCorpus(corpus, cap);
const json = JSON.stringify(trimmed);
const links = trimmed.reduce((n, s) => n + s.items.length + s.ambiguous.length, 0);
console.log(`cap ${cap}: ${trimmed.length}/${corpus.length} sentences, ${links} links, ` +
  `${(json.length / 1e6).toFixed(2)} MB JSON`);
if (out) await Bun.write(out, json);
