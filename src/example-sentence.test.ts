import { describe, expect, test, beforeAll } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDb, getSetting, setSetting } from "./db";
import { seed, type Item } from "./bank";
import { importSentencesFrom, exampleSentence, sentenceNudgeDue, sentenceNudgeLine,
  SENTENCE_NUDGE_KEY, SENTENCE_SETTING, type CorpusSentence } from "./sentences";
import expected from "../data/sentences-bank.json";

const heard = (db: Database, id: number) =>
  db.query("UPDATE cards SET introduced=1, state='review' WHERE item_id=? AND mode='listening'").run(id);
const introduced = (db: Database, id: number) =>
  db.query("UPDATE cards SET introduced=1 WHERE item_id=? AND mode='meaning'").run(id);

describe("exampleSentence", () => {
  let db: Database;
  let t: Item, a: Item, b: Item, c: Item;

  beforeAll(async () => {
    db = openDb(":memory:");
    await seed(db);
    [t, a, b, c] = db.query<Item, []>("SELECT * FROM items ORDER BY id LIMIT 4").all() as [Item, Item, Item, Item];
    const s = (id: number, ja: string, items: number[], ambiguous: number[] = []): CorpusSentence =>
      ({ id, ja, en: `en ${id}`, author: null, items, ambiguous });
    importSentencesFrom(db, { expected, corpus: [
      s(1, "とても長い文ですね、本当に", [t.id, a.id, b.id]),
      s(2, "短い文", [t.id, c.id, b.id]),
      s(3, "中くらいの文", [t.id, a.id, c.id]),
      // t only ambiguous here: never offered as t's example, however short.
      s(4, "超", [a.id, b.id], [t.id]),
    ] });
  });

  test("with nothing known, the shortest certain occurrence", () => {
    expect(exampleSentence(db, t.id)?.id).toBe(2);
  });

  test("a sentence whose other words are introduced beats a shorter one", () => {
    introduced(db, a.id);
    introduced(db, c.id);
    // 3 (a, c) has every other word introduced; 2 still has b.
    expect(exampleSentence(db, t.id)?.id).toBe(3);
  });

  test("every other word known BY EAR beats fewer unintroduced words", () => {
    heard(db, a.id);
    heard(db, b.id);
    // 1 (a, b) is fully heard; 3 is merely introduced (c is a meaning card).
    expect(exampleSentence(db, t.id)).toEqual({ id: 1, ja: "とても長い文ですね、本当に", en: "en 1" });
  });

  test("the target's own state does not matter, and no corpus means null", () => {
    heard(db, t.id);
    expect(exampleSentence(db, t.id)?.id).toBe(1);
    db.exec("DELETE FROM sentence_items; DELETE FROM sentences;");
    expect(exampleSentence(db, t.id)).toBeNull();
  });
});

describe("sentenceNudgeDue", () => {
  test("announces once, the CLI line wraps it, and never when enabled", async () => {
    const db = openDb(":memory:");
    await seed(db);
    const [x, y, z] = db.query<{ id: number }, []>("SELECT id FROM items ORDER BY id LIMIT 3").all();
    importSentencesFrom(db, { expected, corpus: [
      { id: 1, ja: "x", en: "x", author: null, items: [x!.id, y!.id, z!.id], ambiguous: [] }] });
    for (const i of [x!, y!, z!]) heard(db, i.id);
    db.exec("UPDATE sentences SET n_unheard = 0");
    expect(sentenceNudgeDue(db)).toEqual({ withSentence: 3, listening: 3, pct: 100 });
    expect(getSetting(db, SENTENCE_NUDGE_KEY, "0")).toBe("1");
    expect(sentenceNudgeDue(db)).toBeNull();
    expect(sentenceNudgeLine(db)).toBeNull();
    setSetting(db, SENTENCE_NUDGE_KEY, "0");
    setSetting(db, SENTENCE_SETTING, "1");
    expect(sentenceNudgeDue(db)).toBeNull();
    expect(getSetting(db, SENTENCE_NUDGE_KEY, "?")).toBe("0");
  });
});
