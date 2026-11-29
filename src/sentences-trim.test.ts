import { describe, expect, test, beforeAll } from "bun:test";
import { join } from "node:path";
import { ROOT } from "./db";
import { trimCorpus, APP_SENTENCE_CAP, type FullSentence } from "./sentences-trim";
import { ROTATION } from "./sentences";

/**
 * The phone's corpus is a cut of data/sentences.json made at app build time.
 * Nothing about the mapping may change in the cut, or src/sentences.test.ts's
 * hand verification would no longer cover what the phone serves.
 */
describe("trimmed app corpus", () => {
  let full: FullSentence[];
  let trimmed: ReturnType<typeof trimCorpus>;

  beforeAll(async () => {
    full = await Bun.file(join(ROOT, "data", "sentences.json")).json();
    trimmed = trimCorpus(full);
  });

  test("is a row-exact subset of sentences.json (minus enId), in corpus order", () => {
    const byId = new Map(full.map((s) => [s.id, s]));
    const index = new Map(full.map((s, i) => [s.id, i]));
    const bad: number[] = [];
    let lastIndex = -1;
    for (const s of trimmed) {
      const { enId: _enId, ...orig } = byId.get(s.id) ?? ({} as FullSentence);
      if (JSON.stringify(s) !== JSON.stringify(orig)) bad.push(s.id);
      const i = index.get(s.id) ?? -1;
      if (i <= lastIndex) bad.push(s.id);
      lastIndex = i;
    }
    expect(trimmed.length).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  test("keeps every word's ROTATION shortest sentences, in pickSentence's order", () => {
    // These are exactly what a learner who knows every word is served, so the
    // cut must not change them.
    const kept = new Set(trimmed.map((s) => s.id));
    const byTarget = new Map<number, FullSentence[]>();
    for (const s of full) for (const i of s.items) (byTarget.get(i) ?? byTarget.set(i, []).get(i)!).push(s);
    const missing: string[] = [];
    for (const [item, list] of byTarget) {
      const n = (s: FullSentence) => s.items.length + s.ambiguous.length;
      for (const s of list.sort((a, b) => n(a) - n(b) || a.id - b.id).slice(0, ROTATION)) {
        if (!kept.has(s.id)) missing.push(`${item}:${s.id}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("every word that can be a target still can, with at most CAP sentences of its own choosing", () => {
    const targets = (c: { items: number[] }[]) => new Set(c.flatMap((s) => s.items));
    expect(targets(trimmed).size).toBe(targets(full).size);
    // Each kept sentence was chosen for at least one of its targets, so the
    // total is bounded by CAP per target.
    expect(trimmed.length).toBeLessThanOrEqual(targets(full).size * APP_SENTENCE_CAP);
    // ...and it really is a cut: the point is a small study.db.
    expect(trimmed.length).toBeLessThan(full.length / 3);
  });

  test("deterministic: the same input gives byte-identical output", () => {
    expect(JSON.stringify(trimCorpus(full))).toBe(JSON.stringify(trimmed));
  });

  test("fills past the shortest with sentences whose context is introduced earliest", () => {
    // Word 1 only ever as the target (context words as ambiguous, so no other
    // word competes). Five two-word sentences fill rule 1; with one slot left,
    // rule 2 takes 7 (context 2,3,4: met early) over the SHORTER 8 (context
    // 900,901: N4 words a learner meets months later).
    const mk = (id: number, ctx: number[]): FullSentence =>
      ({ id, ja: "x", en: "x", author: null, items: [1], ambiguous: ctx });
    const c = [1, 2, 3, 4, 5].map((i) => mk(i, [500 + i]));
    c.push(mk(7, [2, 3, 4]), mk(8, [900, 901]));
    expect(trimCorpus(c, ROTATION + 1).map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 7]);
  });
});
