/**
 * Regression and behaviour tests for:
 *   1. Gloss corrections (あそこ, 開く【あく】, 厚い)
 *   2. Logging the learner's response in reviews.response (+ migration)
 *   3. Leech re-teach (>= 6 rating-1 reviews since introduced_at)
 *   4. Pending-taught session cap (<= 4 untested taught cards, 10m delay kept)
 *   5. Per-mode slow threshold (22 s production, 12 s MC)
 *   6. Cantonese in the question (production prompt, meaning/listening choices)
 */
import { describe, expect, test, beforeAll } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, setSetting, MODES } from "./db";
import { seed, applyGlossCorrections, displayGloss, glossIndex, productionPrompt, type Item } from "./bank";
import {
  nextQuestion, introduceCard, grade, buildQuestion, slowThresholdFor,
  INTRODUCE_DELAY_MS, LEECH_LAPSES, MAX_PENDING_TAUGHT, pendingTaughtCount, isLeech,
  SLOW_MS, PRODUCTION_SLOW_MS, DONT_KNOW, newIntroducedToday, newCardsHeldBack,
} from "./quiz";
import { parseCantonese, cantoneseFor, questionCantonese, type CantoneseIndex } from "./cantonese";
import { hintPolicy } from "./mnemonics";
import { unheardDrift } from "./sentences";

function smallDeck(): Database {
  const db = openDb(":memory:");
  const ins = db.query(
    "INSERT INTO items (level, expression, reading, meaning, has_kanji) VALUES (?,?,?,?,?)");
  const card = db.query("INSERT INTO cards (item_id, mode, due, introduced) VALUES (?,?,0,0)");
  for (let i = 1; i <= 30; i++) {
    ins.run("N5", `語${i}`, `ご${i}`, `word ${i}`, 1);
    for (const m of MODES) card.run(i, m);
  }
  return db;
}

const cardRow = (db: Database, id: number, mode: string) =>
  db.query<any, [number, string]>("SELECT * FROM cards WHERE item_id=? AND mode=?").get(id, mode)!;

const mulberry = (seedN: number) => () => {
  seedN |= 0; seedN = (seedN + 0x6d2b79f5) | 0;
  let t = Math.imul(seedN ^ (seedN >>> 15), 1 | seedN);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// --------------------------------------------------------- 1. Gloss corrections

describe("gloss corrections for あそこ, 開く(あく), 厚い", () => {
  let db: Database;
  beforeAll(async () => {
    db = openDb(":memory:");
    const res = await seed(db);
    expect(res.corrections.stale).toEqual([]);
    expect(res.corrections.missing).toEqual([]);
  });

  const find = (expression: string, reading: string) =>
    db.query<Item, [string, string]>("SELECT * FROM items WHERE expression=? AND reading=?").get(expression, reading)!;

  test("あそこ shows 'over there (far from both)' and is unique in the bank", () => {
    const it = find("あそこ", "あそこ");
    const gloss = displayGloss(db, it);
    const prod = productionPrompt(db, it);
    expect(gloss).toBe("over there (far from both)");
    expect(prod).toEqual({ prompt: "over there (far from both)", alsoAccept: [] });
    expect(glossIndex(db).sharing(gloss, it.id)).toEqual([]);
    // Distinct from そこ, あちら, あっち.
    expect(displayGloss(db, find("そこ", "そこ"))).not.toBe(gloss);
    expect(displayGloss(db, find("あちら", "あちら"))).not.toBe(gloss);
    expect(displayGloss(db, find("あっち", "あっち"))).not.toBe(gloss);
  });

  test("開く(あく) reads as intransitive, differs from 開ける and 開く(ひらく), and is unique", () => {
    const aku = find("開く", "あく");
    const akeru = find("開ける", "あける");
    const hiraku = find("開く", "ひらく");
    const gloss = displayGloss(db, aku);
    const prod = productionPrompt(db, aku);
    expect(gloss).toBe("to open (by itself)");
    expect(prod).toEqual({ prompt: "to open (by itself)", alsoAccept: [] });
    expect(glossIndex(db).sharing(gloss, aku.id)).toEqual([]);
    expect(displayGloss(db, akeru)).toBe("to open (v.t.)");
    expect(displayGloss(db, hiraku)).not.toBe(gloss);
  });

  test("厚い puts 'thick' first and is unique in the bank", () => {
    const it = find("厚い", "あつい");
    const gloss = displayGloss(db, it);
    const prod = productionPrompt(db, it);
    expect(gloss).toBe("thick");
    expect(prod).toEqual({ prompt: "thick", alsoAccept: [] });
    expect(glossIndex(db).sharing(gloss, it.id)).toEqual([]);
  });

  test("re-applying gloss corrections is idempotent with zero stale/missing", async () => {
    const second = await applyGlossCorrections(db);
    expect(second).toEqual({ applied: 0, stale: [], missing: [] });
  });
});

// --------------------------------------------------------- 2. Log the response

describe("reviews.response logging and migration", () => {
  test("grade logs typed text for production, choice TEXT for MC, and DONT_KNOW as-is", () => {
    const db = smallDeck();
    const item = db.query<Item, [number]>("SELECT * FROM items WHERE id=?").get(1)!;
    const lastResponse = () =>
      db.query<{ response: string | null }, []>("SELECT response FROM reviews ORDER BY id DESC LIMIT 1").get()!.response;

    // Production: typed kana (wrong and right) + DONT_KNOW.
    const prodQ = buildQuestion(db, item, "production", false, mulberry(1));
    grade(db, prodQ, "まちがい", 3000, { now: 10_000 });
    expect(lastResponse()).toBe("まちがい");
    grade(db, prodQ, "ご1", 3000, { now: 20_000 });
    expect(lastResponse()).toBe("ご1");
    grade(db, prodQ, DONT_KNOW, 1000, { now: 30_000 });
    expect(lastResponse()).toBe(DONT_KNOW);

    // Multiple choice (meaning, reading, listening): choice TEXT, not numeric index.
    for (const mode of ["meaning", "reading", "listening"] as const) {
      const q = buildQuestion(db, item, mode, false, mulberry(2));
      const wrongIdx = (q.answerIndex + 1) % q.choices.length;
      grade(db, q, String(wrongIdx), 2000, { now: 40_000 });
      expect(lastResponse()).toBe(q.choices[wrongIdx]!);

      grade(db, q, q.answerIndex, 2000, { now: 50_000 });
      expect(lastResponse()).toBe(q.choices[q.answerIndex]!);

      grade(db, q, DONT_KNOW, 1000, { now: 60_000 });
      expect(lastResponse()).toBe(DONT_KNOW);
    }
    db.close();
  });

  test("migration adds nullable response TEXT to an existing pre-migration DB idempotently", () => {
    const path = join(mkdtempSync(join(tmpdir(), "jlpt-resp-mig-")), "old.db");
    const old = new Database(path, { create: true });
    // Exact phone-DB reviews shape prior to this change (has sentence_id, no response).
    old.exec(`CREATE TABLE reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, mode TEXT NOT NULL,
      rating INTEGER NOT NULL, correct INTEGER NOT NULL, ts INTEGER NOT NULL,
      elapsed_ms INTEGER, sentence_id INTEGER)`);
    old.query("INSERT INTO reviews (item_id,mode,rating,correct,ts,elapsed_ms) VALUES (17,'production',1,0,1000,5000)").run();
    old.close();

    const db = openDb(path);
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(reviews)").all().map((c) => c.name);
    expect(cols).toContain("response");
    expect(db.query<{ n: number; response: string | null }, []>(
      "SELECT COUNT(*) AS n, response FROM reviews").get())
      .toEqual({ n: 1, response: null });
    db.close();

    // Second open (migration re-run) must be harmless.
    const again = openDb(path);
    expect(again.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM reviews").get()!.n).toBe(1);
    again.close();
  });
});

// ------------------------------------------------------------ 3. Leech re-teach

describe("leech re-teach", () => {
  test("a card with >= 6 rating-1 reviews since introduced_at is served as a teach card when next due", () => {
    expect(LEECH_LAPSES).toBe(6);
    const db = smallDeck();
    let t = 1_788_000_000_000;
    const first = nextQuestion(db, { now: t, mode: "production", rng: mulberry(1) })!;
    expect(first.teachFirst).toBe(true);
    introduceCard(db, first.itemId, "production", t);
    t += INTRODUCE_DELAY_MS;

    // 5 misses: still tested, not yet a leech.
    for (let i = 0; i < 5; i++) {
      const q = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(i + 2) })!;
      expect(q.itemId).toBe(first.itemId);
      expect(q.teachFirst).toBeUndefined();
      const r = grade(db, q, "ちがう", 3000, { now: t, rng: mulberry(i + 10) });
      expect(r.rating).toBe(1);
      t = r.nextDue;
    }

    // 6th miss: still a test on this review, then crosses the leech threshold.
    const sixth = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(20) })!;
    expect(sixth.teachFirst).toBeUndefined();
    const r6 = grade(db, sixth, "ちがう", 3000, { now: t, rng: mulberry(21) });
    expect(r6.rating).toBe(1);
    expect(isLeech(db, first.itemId, "production")).toBe(true);
    t = r6.nextDue;

    // Next time due: served as a teach card again, NOT tested.
    const leech = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(22) })!;
    expect(leech.itemId).toBe(first.itemId);
    expect(leech.mode).toBe("production");
    expect(leech.isNew).toBe(false);
    expect(leech.isLeech).toBe(true);
    expect(leech.teachFirst).toBe(true);
    expect(leech.audioText).toBe(`ご${first.itemId}`);
    expect(leech.audioIsStimulus).toBe(false);
    // The app's teachView uses hintPolicy("teach") -> "open".
    expect(hintPolicy("teach")).toBe("open");
    db.close();
  });

  test("re-teaching a leech resets FSRS state, restarts lapse count, and writes no review row", () => {
    const db = smallDeck();
    let t = 1_788_000_000_000;
    const first = nextQuestion(db, { now: t, mode: "production", rng: mulberry(1) })!;
    introduceCard(db, first.itemId, "production", t);
    t += INTRODUCE_DELAY_MS;

    for (let i = 0; i < 6; i++) {
      const q = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(i + 2) })!;
      const r = grade(db, q, "ちがう", 3000, { now: t, rng: mulberry(i + 20) });
      t = r.nextDue;
    }

    const beforeCard = cardRow(db, first.itemId, "production");
    expect(beforeCard.difficulty).toBeGreaterThan(8);
    const reviewsBefore = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM reviews").get()!.n;

    const leech = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(30) })!;
    expect(leech.teachFirst).toBe(true);
    const { due } = introduceCard(db, leech.itemId, leech.mode, t);

    // No review row written; card reset to virgin learning state with fresh introduced_at.
    expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM reviews").get()!.n).toBe(reviewsBefore);
    const reset = cardRow(db, first.itemId, "production");
    expect(reset.introduced).toBe(1);
    expect(reset.introduced_at).toBe(t);
    expect(reset.state).toBe("learning");
    expect(reset.step).toBe(0);
    expect(reset.stability).toBeNull();
    expect(reset.difficulty).toBeNull();
    expect(reset.last_review).toBeNull();
    expect(due).toBe(t + INTRODUCE_DELAY_MS);
    expect(reset.due).toBe(t + INTRODUCE_DELAY_MS);
    expect(isLeech(db, first.itemId, "production")).toBe(false);

    // After 10 min, it is tested normally again (lapse count restarted at 0).
    t += INTRODUCE_DELAY_MS;
    const after = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(31) })!;
    expect(after.itemId).toBe(first.itemId);
    expect(after.teachFirst).toBeUndefined();

    // Needs 6 fresh lapses since the new introduced_at to become a leech again.
    for (let i = 0; i < 5; i++) {
      const q = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(i + 40) })!;
      expect(q.teachFirst).toBeUndefined();
      t = grade(db, q, "ちがう", 3000, { now: t, rng: mulberry(i + 50) }).nextDue;
    }
    const sixthAgain = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(60) })!;
    expect(sixthAgain.teachFirst).toBeUndefined();
    t = grade(db, sixthAgain, "ちがう", 3000, { now: t, rng: mulberry(61) }).nextDue;
    expect(nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(62) })!.teachFirst).toBe(true);
    db.close();
  });

  test("only rating-1 reviews count toward the leech threshold", () => {
    const db = smallDeck();
    let t = 1_788_000_000_000;
    const first = nextQuestion(db, { now: t, mode: "meaning", rng: mulberry(1) })!;
    introduceCard(db, first.itemId, "meaning", t);
    t += INTRODUCE_DELAY_MS;

    // 5 misses + 4 correct (Good/Hard) = 9 reviews, only 5 rating-1 -> NOT a leech.
    for (let i = 0; i < 5; i++) {
      const q = nextQuestion(db, { now: t, mode: "meaning", newLimit: 0, rng: mulberry(i + 2) })!;
      t = grade(db, q, (q.answerIndex + 1) % 4, 1000, { now: t, rng: mulberry(i + 10) }).nextDue;
    }
    for (let i = 0; i < 4; i++) {
      const q = nextQuestion(db, { now: t, mode: "meaning", newLimit: 0, rng: mulberry(i + 20) })!;
      expect(q.teachFirst).toBeUndefined();
      t = grade(db, q, q.answerIndex, 20_000, { now: t, rng: mulberry(i + 30) }).nextDue;
    }
    const next = nextQuestion(db, { now: t, mode: "meaning", newLimit: 0, rng: mulberry(40) })!;
    expect(next.teachFirst).toBeUndefined();
    db.close();
  });

  test("mock exam (teachNew: false) never re-teaches a leech", () => {
    const db = smallDeck();
    let t = 1_788_000_000_000;
    const first = nextQuestion(db, { now: t, mode: "meaning", rng: mulberry(1) })!;
    introduceCard(db, first.itemId, "meaning", t);
    t += INTRODUCE_DELAY_MS;
    for (let i = 0; i < 6; i++) {
      const q = nextQuestion(db, { now: t, mode: "meaning", newLimit: 0, rng: mulberry(i + 2) })!;
      t = grade(db, q, (q.answerIndex + 1) % 4, 1000, { now: t, rng: mulberry(i + 10) }).nextDue;
    }
    const examQ = nextQuestion(db, { now: t, mode: "meaning", newLimit: 0, teachNew: false, rng: mulberry(99) })!;
    expect(examQ.teachFirst).toBeUndefined();
    db.close();
  });

  test("re-teaching a graduated listening leech keeps sentences.n_unheard free of drift", () => {
    const db = smallDeck();
    let t = 1_788_000_000_000;
    db.query("INSERT INTO sentences (id, ja, en, n_items, n_unheard) VALUES (1, '文', 's', 1, 1)").run();
    db.query("INSERT INTO sentence_items (sentence_id, item_id, ambiguous) VALUES (1, 1, 0)").run();

    // Graduate item 1 listening (easy -> jumps straight to 'review', n_unheard 1 -> 0).
    const q0 = nextQuestion(db, { now: t, mode: "listening", rng: mulberry(1) })!;
    expect(q0.itemId).toBe(1);
    t = grade(db, q0, q0.answerIndex, 500, { now: t, easy: true, rng: mulberry(2) }).nextDue;
    expect(unheardDrift(db)).toEqual([]);

    // Now fail 6 times so it becomes a leech in 'relearning'.
    for (let i = 0; i < 6; i++) {
      const q = nextQuestion(db, { now: t, mode: "listening", newLimit: 0, rng: mulberry(i + 3) })!;
      t = grade(db, q, (q.answerIndex + 1) % 4, 500, { now: t, rng: mulberry(i + 20) }).nextDue;
    }
    const leech = nextQuestion(db, { now: t, mode: "listening", newLimit: 0, rng: mulberry(50) })!;
    expect(leech.teachFirst).toBe(true);
    introduceCard(db, leech.itemId, "listening", t);
    expect(unheardDrift(db)).toEqual([]);
    db.close();
  });
});

// ------------------------------------------------ 4. Do not out-teach session

describe("pending-taught session cap", () => {
  test("stops introducing new cards once 4 taught cards await their first test, keeping 10m delay", () => {
    expect(INTRODUCE_DELAY_MS).toBe(600_000);
    expect(MAX_PENDING_TAUGHT).toBe(4);
    const db = smallDeck();
    setSetting(db, "new_per_day", "20");
    const t = 1_788_000_000_000;

    for (let i = 0; i < 4; i++) {
      const q = nextQuestion(db, { now: t + i * 2000, rng: mulberry(i + 1) })!;
      expect(q.isNew).toBe(true);
      expect(q.teachFirst).toBe(true);
      introduceCard(db, q.itemId, q.mode, t + i * 2000);
    }
    expect(pendingTaughtCount(db)).toBe(4);
    // 5th introduction is blocked even though daily budget has 16 left.
    expect(nextQuestion(db, { now: t + 10_000, rng: mulberry(99) })).toBeNull();
    db.close();
  });

  test("grading one pending taught card drops the queue below 4 and unlocks new cards again", () => {
    const db = smallDeck();
    setSetting(db, "new_per_day", "20");
    const t = 1_788_000_000_000;

    // Stagger introductions by 60s so card 1 becomes due while cards 2..4 still wait.
    for (let i = 0; i < 4; i++) {
      const q = nextQuestion(db, { now: t + i * 60_000, rng: mulberry(i + 1) })!;
      introduceCard(db, q.itemId, q.mode, t + i * 60_000);
    }
    expect(pendingTaughtCount(db)).toBe(4);
    expect(nextQuestion(db, { now: t + 200_000, rng: mulberry(10) })).toBeNull();

    // At t + 10m, card 1 is due and tested; cards 2..4 are still waiting.
    const dueTime = t + INTRODUCE_DELAY_MS;
    const due1 = nextQuestion(db, { now: dueTime, rng: mulberry(11) })!;
    expect(due1.isNew).toBe(false);
    expect(due1.teachFirst).toBeUndefined();
    const ans = due1.mode === "production" ? due1.answer : due1.answerIndex;
    grade(db, due1, ans, 2000, { now: dueTime, rng: mulberry(12) });
    expect(pendingTaughtCount(db)).toBe(3);

    // Now a 5th new card CAN be introduced.
    const fifth = nextQuestion(db, { now: dueTime + 1000, rng: mulberry(13) })!;
    expect(fifth.isNew).toBe(true);
    expect(fifth.teachFirst).toBe(true);
    db.close();
  });

  test("due review cards are still served even while 4 taught cards wait", () => {
    const db = smallDeck();
    setSetting(db, "new_per_day", "20");
    const t = 1_788_000_000_000;

    // Introduce and grade 1 card so we have a regular review due later.
    const r0 = nextQuestion(db, { now: t, rng: mulberry(1) })!;
    const res = grade(db, r0, r0.mode === "production" ? r0.answer : r0.answerIndex, 1000, { now: t, rng: mulberry(2) });
    const dueAt = res.nextDue;

    // Teach 4 new cards right before that review comes due.
    for (let i = 0; i < 4; i++) {
      const q = nextQuestion(db, { now: dueAt - 10_000 + i * 1000, rng: mulberry(i + 10) })!;
      introduceCard(db, q.itemId, q.mode, dueAt - 10_000 + i * 1000);
    }
    expect(pendingTaughtCount(db)).toBe(4);

    // The due review card MUST still be served.
    const due = nextQuestion(db, { now: dueAt, rng: mulberry(50) })!;
    expect(due.itemId).toBe(r0.itemId);
    expect(due.mode).toBe(r0.mode);
    expect(due.isNew).toBe(false);
    db.close();
  });

  test("a re-taught leech counts toward the pending-taught cap", () => {
    const db = smallDeck();
    setSetting(db, "new_per_day", "20");
    let t = 1_788_000_000_000;

    // Make card 1 a leech and re-teach it.
    const c1 = nextQuestion(db, { now: t, mode: "production", rng: mulberry(1) })!;
    introduceCard(db, c1.itemId, "production", t);
    t += INTRODUCE_DELAY_MS;
    for (let i = 0; i < 6; i++) {
      const q = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(i + 2) })!;
      t = grade(db, q, "ちがう", 2000, { now: t, rng: mulberry(i + 10) }).nextDue;
    }
    const leech = nextQuestion(db, { now: t, mode: "production", newLimit: 0, rng: mulberry(20) })!;
    expect(leech.teachFirst).toBe(true);
    introduceCard(db, leech.itemId, leech.mode, t);
    expect(pendingTaughtCount(db)).toBe(1);

    // 3 more new taught cards bring pending total to 4 -> next new card is blocked.
    for (let i = 0; i < 3; i++) {
      const q = nextQuestion(db, { now: t + (i + 1) * 1000, rng: mulberry(i + 30) })!;
      expect(q.isNew).toBe(true);
      introduceCard(db, q.itemId, q.mode, t + (i + 1) * 1000);
    }
    expect(pendingTaughtCount(db)).toBe(4);
    expect(nextQuestion(db, { now: t + 5000, rng: mulberry(40) })).toBeNull();
    db.close();
  });
});

// ------------------------------------------------ 5. Per-mode slow threshold

describe("per-mode slow threshold", () => {
  test("production gets 22 s while meaning and reading stay at 12 s", () => {
    expect(SLOW_MS).toBe(12_000);
    expect(PRODUCTION_SLOW_MS).toBe(22_000);
    const db = smallDeck();
    const item = db.query<Item, [number]>("SELECT * FROM items WHERE id=?").get(1)!;
    const prodQ = buildQuestion(db, item, "production", false, mulberry(1));
    const meaningQ = buildQuestion(db, item, "meaning", false, mulberry(1));
    const readingQ = buildQuestion(db, item, "reading", false, mulberry(1));
    const listeningQ = buildQuestion(db, item, "listening", false, mulberry(1));

    expect(slowThresholdFor(prodQ)).toBe(22_000);
    expect(slowThresholdFor(meaningQ)).toBe(12_000);
    expect(slowThresholdFor(readingQ)).toBe(12_000);
    expect(slowThresholdFor(listeningQ)).toBeGreaterThan(12_000);

    // 15 s correct: Good on production, Hard on meaning and reading.
    expect(grade(db, prodQ, prodQ.answer, 15_000, { now: 100_000 }).rating).toBe(3);
    expect(grade(db, meaningQ, meaningQ.answerIndex, 15_000, { now: 100_000 }).rating).toBe(2);
    expect(grade(db, readingQ, readingQ.answerIndex, 15_000, { now: 100_000 }).rating).toBe(2);

    // 22 s exact is still Good on production; 22.001 s is Hard.
    expect(grade(db, prodQ, prodQ.answer, 22_000, { now: 200_000 }).rating).toBe(3);
    expect(grade(db, prodQ, prodQ.answer, 22_001, { now: 300_000 }).rating).toBe(2);
    db.close();
  });
});

// ------------------------------------------------ 6. Cantonese in the question

describe("Cantonese in the question", () => {
  function homophoneBank(): Database {
    const db = openDb(":memory:");
    const ins = db.query(
      "INSERT INTO items (level, expression, reading, meaning, has_kanji) VALUES (?,?,?,?,?)");
    ins.run("N5", "暑い", "あつい", "hot (in reference to weather), warm", 1);
    ins.run("N5", "熱い", "あつい", "hot (objects)", 1);
    ins.run("N5", "厚い", "あつい", "thick, deep; kind, warm(hearted)", 1);
    ins.run("N5", "開く", "あく", "to open (by itself), to come open", 1);
    ins.run("N5", "開く", "ひらく", "to open; to hold (an event)", 1);
    for (let i = 0; i < 15; i++) ins.run("N5", `語${i}`, `ご${i}`, `filler ${i}`, 1);
    return db;
  }

  const yueIndex = parseCantonese([
    "expression\treading\tcantonese",
    "暑い\tあつい\t熱（天氣）",
    "熱い\tあつい\t熱；燙（物件）",
    "厚い\tあつい\t厚；（感情）深厚",
    "開く\tあく\t開；打開咗（自動詞）",
    "開く\tひらく\t打開；舉辦",
    ...Array.from({ length: 15 }, (_, i) => `語${i}\tご${i}\t詞${i}`),
  ].join("\n"));

  const getItem = (db: Database, expr: string, reading?: string) =>
    reading
      ? db.query<Item, [string, string]>("SELECT * FROM items WHERE expression=? AND reading=?").get(expr, reading)!
      : db.query<Item, [string]>("SELECT * FROM items WHERE expression=?").get(expr)!;

  test("production shows target word's Cantonese under the English prompt and has no choiceItems", () => {
    const db = homophoneBank();
    const target = getItem(db, "開く", "あく");
    const q = buildQuestion(db, target, "production", false, mulberry(1));
    expect(q.choiceItems).toBeUndefined();
    const qy = questionCantonese(yueIndex, q);
    expect(qy.prompt).toBe("開；打開咗（自動詞）");
    expect(qy.choices).toBeUndefined();
    db.close();
  });

  test("meaning MC attaches each choice's true source item, distinguishing homophones", () => {
    const db = homophoneBank();
    const hotWeather = getItem(db, "暑い", "あつい");
    let sawHomophoneDistractor = false;
    for (let seedN = 0; seedN < 200; seedN++) {
      const q = buildQuestion(db, hotWeather, "meaning", false, mulberry(seedN));
      expect(q.choiceItems).toBeDefined();
      expect(q.choiceItems!.length).toBe(q.choices.length);
      expect(q.choiceItems![q.answerIndex]).toEqual({ expression: "暑い", reading: "あつい" });

      // 暑い shows its kanji, so the glosses are withheld (they would repeat it).
      expect(questionCantonese(yueIndex, q)).toEqual({});
      // The same choices on a kana prompt: the mapping itself must still be right.
      const qy = questionCantonese(yueIndex, { ...q, prompt: "あつい" });
      expect(qy.prompt).toBeUndefined();
      expect(qy.choices).toBeDefined();
      for (let i = 0; i < q.choices.length; i++) {
        const ci = q.choiceItems![i]!;
        const row = getItem(db, ci.expression, ci.reading);
        // The choice text MUST be the displayGloss of choiceItems[i].
        expect(displayGloss(db, row)).toBe(q.choices[i]!);
        // The Cantonese for choice i MUST match choiceItems[i], not the target.
        expect(qy.choices![i]).toBe(cantoneseFor(yueIndex, ci.expression, ci.reading));
        if (i !== q.answerIndex && ci.reading === "あつい") {
          sawHomophoneDistractor = true;
          expect(qy.choices![i]).not.toBe("熱（天氣）");
        }
      }
    }
    expect(sawHomophoneDistractor).toBe(true);
    db.close();
  });

  test("listening MC attaches each choice's true source item and excludes homophones", () => {
    const db = homophoneBank();
    const hotWeather = getItem(db, "暑い", "あつい");
    for (let seedN = 0; seedN < 100; seedN++) {
      const q = buildQuestion(db, hotWeather, "listening", false, mulberry(seedN));
      expect(q.choiceItems).toBeDefined();
      expect(q.choiceItems!.length).toBe(q.choices.length);
      expect(q.choiceItems![q.answerIndex]).toEqual({ expression: "暑い", reading: "あつい" });
      const qy = questionCantonese(yueIndex, q);
      expect(qy.prompt).toBeUndefined();
      for (let i = 0; i < q.choices.length; i++) {
        const ci = q.choiceItems![i]!;
        const row = getItem(db, ci.expression, ci.reading);
        expect(displayGloss(db, row)).toBe(q.choices[i]!);
        expect(qy.choices![i]).toBe(cantoneseFor(yueIndex, ci.expression, ci.reading));
        if (i !== q.answerIndex) expect(ci.reading).not.toBe("あつい");
      }
    }
    db.close();
  });

  test("reading cards and teach cards show no question-side Cantonese (no reading leak)", () => {
    const db = homophoneBank();
    const openVi = getItem(db, "開く", "あく");
    const readingQ = buildQuestion(db, openVi, "reading", false, mulberry(1));
    expect(readingQ.choiceItems).toBeUndefined();
    expect(questionCantonese(yueIndex, readingQ)).toEqual({});

    const teachQ = { ...buildQuestion(db, openVi, "production", true, mulberry(1)), teachFirst: true };
    expect(questionCantonese(yueIndex, teachQ)).toEqual({});
    db.close();
  });

  test("real bank + data/cantonese.tsv produce matching Cantonese on production, meaning, and listening", async () => {
    const realYue: CantoneseIndex = parseCantonese(
      await readFile(new URL("../data/cantonese.tsv", import.meta.url), "utf8"),
    );
    const db = openDb(":memory:");
    await seed(db);
    const sample = db.query<Item, []>(
      "SELECT * FROM items WHERE expression IN ('あそこ','開く','厚い','暑い')").all();
    expect(sample.length).toBeGreaterThanOrEqual(4);
    for (const it of sample) {
      const pq = buildQuestion(db, it, "production", false, mulberry(it.id));
      expect(questionCantonese(realYue, pq).prompt).toBe(cantoneseFor(realYue, it.expression, it.reading));

      for (const mode of ["meaning", "listening"] as const) {
        const mq = buildQuestion(db, it, mode, false, mulberry(it.id));
        const qy = questionCantonese(realYue, mq);
        expect(qy.prompt).toBeUndefined();
        if (mode === "meaning" && it.has_kanji) { expect(qy).toEqual({}); continue; }
        expect(qy.choices?.length).toBe(4);
        for (let i = 0; i < 4; i++) {
          const ci = mq.choiceItems![i]!;
          expect(qy.choices![i]).toBe(cantoneseFor(realYue, ci.expression, ci.reading));
        }
      }

      if (it.has_kanji) {
        const rq = buildQuestion(db, it, "reading", false, mulberry(it.id));
        expect(questionCantonese(realYue, rq)).toEqual({});
      }
    }
    db.close();
  });
});

describe("Cantonese on a kanji meaning card", () => {
  test("is withheld: the gloss would repeat the kanji on screen (新しい → 新嘅)", () => {
    const index = parseCantonese("expression\treading\tcantonese\n新しい\tあたらしい\t新嘅\n古い\tふるい\t舊\n");
    const choiceItems = [{ expression: "新しい", reading: "あたらしい" }, { expression: "古い", reading: "ふるい" }];
    const reveal = "新しい【あたらしい】— new";
    expect(questionCantonese(index, { mode: "meaning", prompt: "新しい", reveal, choiceItems })).toEqual({});
    // Listening shows no kanji, so the same choices keep their glosses.
    expect(questionCantonese(index, { mode: "listening", prompt: "", reveal, choiceItems }))
      .toEqual({ choices: ["新嘅", "舊"] });
    // A kana-only meaning card keeps them too.
    expect(questionCantonese(index, { mode: "meaning", prompt: "あたらしい", reveal, choiceItems }).choices)
      .toEqual(["新嘅", "舊"]);
  });
});

describe("review fixes: cap scope, exam, budget, production leak", () => {
  const fillCap = (db: Database, t: number, mode: "listening" | "production" | "any" = "any") => {
    for (let i = 0; i < MAX_PENDING_TAUGHT; i++) {
      const q = nextQuestion(db, { now: t + i * 2000, mode, rng: mulberry(i + 1) })!;
      introduceCard(db, q.itemId, q.mode, t + i * 2000);
    }
  };

  test("the mock exam (teachNew: false) is not blocked by taught cards that wait", () => {
    const db = smallDeck();
    setSetting(db, "new_per_day", "20");
    const t = 1_788_000_000_000;
    fillCap(db, t);
    expect(newCardsHeldBack(db)).toBe(MAX_PENDING_TAUGHT);
    const q = nextQuestion(db, { now: t + 10_000, mode: "meaning", newLimit: 9999, teachNew: false, rng: mulberry(7) });
    expect(q).not.toBeNull();
    expect(q!.teachFirst).toBeUndefined();
    db.close();
  });

  test("waiting listening cards do not hold back new production cards", () => {
    const db = smallDeck();
    setSetting(db, "new_per_day", "20");
    const t = 1_788_000_000_000;
    fillCap(db, t, "listening");
    expect(pendingTaughtCount(db, { mode: "listening" })).toBe(MAX_PENDING_TAUGHT);
    expect(pendingTaughtCount(db, { mode: "production" })).toBe(0);
    const q = nextQuestion(db, { now: t + 10_000, mode: "production", rng: mulberry(8) });
    expect(q?.teachFirst).toBe(true);
    expect(q?.mode).toBe("production");
    db.close();
  });

  test("a re-taught leech does not spend the daily new-word budget", () => {
    const db = smallDeck();
    setSetting(db, "new_per_day", "20");
    const t = 1_788_000_000_000;
    const q0 = nextQuestion(db, { now: t, mode: "production", rng: mulberry(1) })!;
    introduceCard(db, q0.itemId, "production", t);
    const day = 86_400_000;
    for (let k = 0; k < LEECH_LAPSES; k++) {
      const at = t + day * (k + 1);
      const q = buildQuestion(db, { id: q0.itemId, level: "N5", expression: "", reading: "", meaning: "", has_kanji: 1, ...db.query<any, [number]>("SELECT * FROM items WHERE id=?").get(q0.itemId) }, "production", false, mulberry(k));
      grade(db, q, DONT_KNOW, 1000, { now: at });
    }
    const reteachAt = t + day * 10;
    expect(isLeech(db, q0.itemId, "production")).toBe(true);
    introduceCard(db, q0.itemId, "production", reteachAt);
    expect(newIntroducedToday(db, reteachAt)).toBe(0);
    db.close();
  });

  test("production withholds a Cantonese gloss that contains the kanji answer", () => {
    const index = parseCantonese("expression\treading\tcantonese\n社長\tしゃちょう\t社長；公司老闆\n足; 脚\tあし\t腳\n");
    expect(questionCantonese(index, { mode: "production", reveal: "社長【しゃちょう】— company president" })).toEqual({});
    // 腳 is not 脚 (a different code point), and not 足, so nothing typed from it is accepted.
    expect(questionCantonese(index, { mode: "production", reveal: "足; 脚【あし】— foot" })).toEqual({ prompt: "腳" });
  });
});
