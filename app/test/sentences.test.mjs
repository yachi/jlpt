// The sentence corpus on the phone: open.ts imports the build-time cut of
// data/sentences.json (src/sentences-trim.ts) into the sql.js database, keeps
// it in step across re-seeds and backups, and the core's sentence features
// then work through the sql.js adapter exactly as on bun:sqlite.
import { register } from "tsx/esm/api";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import initSqlJs from "sql.js";

register();
const { SqlJsDb } = await import("../src/platform/sqljs-db.ts");
const { openPlatform } = await import("../src/platform/open.ts");
const { MemoryStore } = await import("../src/platform/store.ts");
const { silentSpeech } = await import("../src/platform/speech-base.ts");
const { bankFiles, drive, snapshot, T0 } = await import("./drive.ts");
const { seedFrom } = await import("../../src/bank.ts");
const { initSchema, getSetting, setSetting } = await import("../../src/schema.ts");
const { nextQuestion } = await import("../../src/quiz.ts");
const { trimCorpus } = await import("../../src/sentences-trim.ts");
const { importSentencesFrom, exampleSentence, recomputeUnheard, unheardDrift, SENTENCE_SETTING } =
  await import("../../src/sentences.ts");

const SQL = await initSqlJs();
const FILES = bankFiles();
const data = (f) => readFileSync(new URL(`../../data/${f}`, import.meta.url), "utf8");
const FULL = JSON.parse(data("sentences.json"));
const CUT = trimCorpus(FULL);
const BLACKLIST = data("sentence-blacklist.txt");
const EXPECTED = JSON.parse(data("sentences-bank.json"));
const bank = { files: FILES, hash: "test-hash", hashKey: "app_bank_files_hash" };

/** What sentence-files.ts provides on the device, counting loads. */
function source(over = {}) {
  const s = {
    hash: "corpus-1", hashKey: "app_sentences_hash", loads: 0,
    async load() { s.loads++; return { corpus: CUT, blacklist: BLACKLIST, expected: EXPECTED }; },
    ...over,
  };
  return s;
}
const open = (store, sentences, extra = {}) =>
  openPlatform({ SQL, store, speech: silentSpeech, bank, sentences, saveDelayMs: 1, now: () => T0, ...extra });
const count = (db) => db.query("SELECT COUNT(*) AS n FROM sentences").get().n;
const blacklisted = new Set(BLACKLIST.split("\n").map((l) => Number.parseInt(l.split("#")[0].trim(), 10))
  .filter(Number.isInteger));
const CUT_ROWS = CUT.filter((s) => !blacklisted.has(s.id)).length;

test("first launch imports the cut; a relaunch neither re-parses nor rewrites", async () => {
  const store = new MemoryStore();
  const src = source();
  const p1 = await open(store, src);
  assert.equal(p1.sentences.sentences, CUT_ROWS);
  assert.equal(count(p1.db), CUT_ROWS);
  assert.equal(getSetting(p1.db, SENTENCE_SETTING, "0"), "0", "imported, but sentence listening stays off");
  await p1.save();
  const saves = store.saves;

  const p2 = await open(store, src);
  assert.equal(p2.sentences, "current");
  assert.equal(src.loads, 1, "the corpus is parsed once, not on every launch");
  assert.equal(p2.persister.isDirty, false);
  await p2.save();
  assert.equal(store.saves, saves);
});

test("a corpus update re-imports; a re-seed of the same bank keeps the rows", async () => {
  const store = new MemoryStore();
  const p1 = await open(store, source());
  drive(p1.db, 20, 3);
  await p1.save();
  const reviews = snapshot(p1.db, T0).reviews;

  const p2 = await open(store, source(), { bank: { ...bank, hash: "lists-v2" } });
  assert.ok(p2.seeded, "re-seeded");
  assert.equal(p2.sentences, "current", "same bank identity: seedFrom kept the links");
  assert.equal(count(p2.db), CUT_ROWS);

  const p3 = await open(store, source({ hash: "corpus-2" }));
  assert.equal(p3.sentences.sentences, CUT_ROWS, "replaced, not appended");
  assert.equal(count(p3.db), CUT_ROWS);
  assert.equal(p3.persister.isDirty, true, "the import must reach the store");
  assert.deepEqual(snapshot(p3.db, T0).reviews, reviews);
  assert.deepEqual(unheardDrift(p3.db), [], "n_unheard recomputed from the cards being kept");
});

test("links dropped by a re-seed (bank identity changed) come back on the next open", async () => {
  const store = new MemoryStore();
  const p1 = await open(store, source());
  // What seedFrom() does when the fingerprint changes.
  p1.db.exec("DELETE FROM sentence_items; DELETE FROM sentences;");
  await p1.save();
  const p2 = await open(store, source());
  assert.equal(count(p2.db), CUT_ROWS);
});

test("a corpus for another bank is refused once, stamped, and the app opens anyway", async () => {
  const store = new MemoryStore();
  const src = source({ async load() { src.loads++; return { corpus: CUT, blacklist: BLACKLIST,
    expected: { ...EXPECTED, fingerprint: "0".repeat(64) } }; } });
  const p1 = await open(store, src);
  assert.equal(p1.sentences, "refused");
  assert.equal(count(p1.db), 0);
  assert.ok(nextQuestion(p1.db, { now: T0 }), "still studies");
  await p1.save();
  const p2 = await open(store, src);
  assert.equal(p2.sentences, "current");
  assert.equal(src.loads, 1, "a refusal is not retried on every launch");
});

test("a corpus that cannot be loaded is not stamped, and is retried", async () => {
  const store = new MemoryStore();
  const p1 = await open(store, source({ async load() { throw new Error("404"); } }));
  assert.equal(p1.sentences, "unavailable");
  await p1.save();
  const p2 = await open(store, source());
  assert.equal(count(p2.db), CUT_ROWS);
});

test("a CLI backup with the FULL corpus is restored with the cut; progress and the setting kept", async () => {
  // As the desktop CLI leaves it after `import-sentences` + `set sentence_listening 1`.
  const cli = SqlJsDb.open(SQL);
  initSchema(cli);
  seedFrom(cli, FILES, T0);
  importSentencesFrom(cli, { corpus: FULL, blacklist: BLACKLIST, expected: EXPECTED });
  setSetting(cli, SENTENCE_SETTING, "1");
  const s = drive(cli, 30, 17);
  const backup = cli.export();
  assert.ok(count(cli) > 40000);

  const store = new MemoryStore();
  const phone = await open(store, source());
  await phone.importBackup(backup);
  assert.equal(count(phone.db), CUT_ROWS, "replaced by the cut, so saves stay small");
  assert.ok(store.bytes.length < backup.length / 3, `${store.bytes.length} vs ${backup.length}`);
  assert.equal(getSetting(phone.db, SENTENCE_SETTING, "0"), "1");
  const a = snapshot(phone.db, s.now), b = snapshot(cli, s.now);
  assert.deepEqual(a.reviews, b.reviews);
  assert.deepEqual(a.introduced, b.introduced);
  assert.deepEqual(unheardDrift(phone.db), []);

  // ...and the phone's own export round-trips without another import.
  const src = source();
  const other = await open(new MemoryStore(), src);
  await other.importBackup(await phone.exportBackup());
  assert.equal(src.loads, 1, "only the first launch; the backup's stamp is current");
  assert.equal(count(other.db), CUT_ROWS);
});

test("sentence listening and example sentences work through sql.js", async () => {
  const p = await open(new MemoryStore(), source());
  const db = p.db;
  setSetting(db, SENTENCE_SETTING, "1");
  // A learner who knows every word by ear, with every listening card due.
  db.exec("UPDATE cards SET introduced = 1, state = 'review', stability = 10, difficulty = 5, due = 0, last_review = 0 WHERE mode = 'listening'");
  recomputeUnheard(db);
  const q = nextQuestion(db, { now: T0, mode: "listening", rng: () => 0.3 });
  assert.ok(q?.sentenceId, "a sentence stimulus was chosen");
  assert.equal(q.audioIsStimulus, true);

  // exampleSentence uses numbered parameters (?1); sql.js must bind them as bun:sqlite does.
  const ex = exampleSentence(db, q.itemId);
  assert.ok(ex && ex.ja && ex.en);
  const linked = db.query("SELECT 1 AS ok FROM sentence_items WHERE sentence_id = ? AND item_id = ? AND ambiguous = 0")
    .get(ex.id, q.itemId);
  assert.ok(linked, "the example really contains the word");
});
