/**
 * The sentence corpus, as open.ts's SentenceSource.
 *
 * The corpus itself is the build-time cut of ../data/sentences.json that
 * vite.config.ts writes to dist/sentences.json; only its hash, the blacklist
 * and the bank identity it was built against are in the JS bundle. Like
 * bank-files.ts, everything comes from ../data at build time, never a copy.
 */
import { SENTENCES_HASH, SENTENCE_BLACKLIST, SENTENCE_BANK } from "virtual:sentence-corpus";
import type { CorpusSentence } from "../../src/sentences";
import type { SentenceSource } from "./platform/open";
import { SENTENCES_URL } from "./platform/types";

/** settings key under which the last import's stamp is stored (see open.ts). */
export const SENTENCES_HASH_KEY = "app_sentences_hash";

export const SENTENCE_SOURCE: SentenceSource = {
  hash: SENTENCES_HASH,
  hashKey: SENTENCES_HASH_KEY,
  async load() {
    // A local file inside the app bundle (Capacitor serves dist/ itself), so
    // this works offline; a failure is a broken build, which open.ts retries.
    const r = await fetch(SENTENCES_URL);
    if (!r.ok) throw new Error(`${SENTENCES_URL}: HTTP ${r.status}`);
    return { corpus: await r.json() as CorpusSentence[], blacklist: SENTENCE_BLACKLIST, expected: SENTENCE_BANK };
  },
};
