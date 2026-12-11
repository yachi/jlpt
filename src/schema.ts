/**
 * The schema and settings helpers, with no I/O.
 *
 * Split out of db.ts so the Android build (sql.js in a WebView) can create the
 * exact same tables: db.ts drags in node:fs/node:path and bun:sqlite, which a
 * WebView bundle cannot load. Connection-level PRAGMAs (WAL, busy_timeout) are
 * NOT here -- they describe a file shared between processes, which only the CLI
 * has, and sql.js has no WAL at all.
 */
import type { Db } from "./sqlite";

/** Question modes. Each (item, mode) pair is scheduled as its own FSRS card. */
export const MODES = ["meaning", "reading", "listening", "production"] as const;
export type Mode = (typeof MODES)[number];

/** Which JLPT scoring section each mode feeds, per jlpt.jp scoring sections. */
export const MODE_SECTION: Record<Mode, "knowledge" | "listening"> = {
  meaning: "knowledge",
  reading: "knowledge",
  listening: "listening",
  production: "knowledge",
};

/** Every table and index. Idempotent: each statement is IF NOT EXISTS. */
export const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS items (
    id          INTEGER PRIMARY KEY,
    level       TEXT NOT NULL,               -- 'N5' | 'N4'
    expression  TEXT NOT NULL,
    reading     TEXT NOT NULL,
    meaning     TEXT NOT NULL,
    has_kanji   INTEGER NOT NULL DEFAULT 0,
    UNIQUE (level, expression, reading)
  );

  CREATE TABLE IF NOT EXISTS cards (
    item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    mode        TEXT    NOT NULL,
    stability   REAL,
    difficulty  REAL,
    state       TEXT    NOT NULL DEFAULT 'learning',
    step        INTEGER,
    due         INTEGER NOT NULL,            -- epoch ms
    last_review INTEGER,
    introduced  INTEGER NOT NULL DEFAULT 0,  -- 0 = still in the new queue
    -- When the word was first SHOWN, which is not when it was first tested.
    -- The daily new-card budget is spent by introducing a word, so it has to
    -- be counted here: a card taught but not yet quizzed writes no review row.
    introduced_at INTEGER,
    PRIMARY KEY (item_id, mode)
  );

  CREATE TABLE IF NOT EXISTS reviews (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id   INTEGER NOT NULL,
    mode      TEXT    NOT NULL,
    rating    INTEGER NOT NULL,
    correct   INTEGER NOT NULL,
    ts        INTEGER NOT NULL,
    elapsed_ms INTEGER,
    -- Which stimulus was played, when it was a sentence rather than the word.
    -- Without it the review log cannot tell the two apart, and the Hard-rate
    -- check that decides whether sentences flood the queue is impossible.
    sentence_id INTEGER,
    -- What the learner actually gave: the typed string on production, the
    -- chosen choice TEXT (not its shuffled index) on multiple choice, or
    -- DONT_KNOW ("?"). Without it the review log records that a word was missed
    -- without recording what the learner mixed it up with.
    response  TEXT
  );

  -- Sentence stimuli for listening cards. Loaded by "cli import-sentences"
  -- from data/sentences.json; everything here is derived, so a reimport is
  -- the repair path for any drift.
  CREATE TABLE IF NOT EXISTS sentences (
    id        INTEGER PRIMARY KEY,          -- Tatoeba id: attribution + blacklisting
    ja        TEXT NOT NULL,
    en        TEXT NOT NULL,
    author    TEXT,
    n_items   INTEGER NOT NULL,             -- bank words in the sentence
    -- ...of which not yet known BY EAR. Materialised: the correlated
    -- NOT EXISTS this replaces is the shape that caused the 29x regression
    -- fixed by idx_reviews_item below. Pay at write time, once per graduation.
    n_unheard INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sentence_items (
    sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
    item_id     INTEGER NOT NULL REFERENCES items(id)     ON DELETE CASCADE,
    ambiguous   INTEGER NOT NULL DEFAULT 0,  -- context-only, never a target
    PRIMARY KEY (sentence_id, item_id)
  );

  CREATE TABLE IF NOT EXISTS exams (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    level     TEXT NOT NULL,
    ts        INTEGER NOT NULL,
    knowledge_score INTEGER NOT NULL,
    knowledge_max   INTEGER NOT NULL,
    listening_score INTEGER NOT NULL,
    listening_max   INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);

  -- Words whose kanji actively mislead a Chinese/Cantonese reader.
  -- These keep their meaning card even when skip_meaning_for_kanji is on.
  CREATE TABLE IF NOT EXISTS false_friends (expression TEXT PRIMARY KEY);

  CREATE INDEX IF NOT EXISTS idx_cards_due  ON cards(introduced, due);
  CREATE INDEX IF NOT EXISTS idx_reviews_ts ON reviews(ts);
  -- nextQuestion() runs a correlated "when did I last see this word?" subquery
  -- per candidate row for the sibling cooldown. Without this index that is a
  -- full scan of reviews on every single call, and reviews grows forever.
  CREATE INDEX IF NOT EXISTS idx_reviews_item ON reviews(item_id, ts);
  CREATE INDEX IF NOT EXISTS idx_reviews_item_mode_id ON reviews(item_id, mode, id);
  CREATE INDEX IF NOT EXISTS idx_sentence_items_item ON sentence_items(item_id, sentence_id);
`;

/**
 * Create (or upgrade) the schema on any connection. Callers enable
 * `PRAGMA foreign_keys` themselves: it is per-connection state, and sql.js
 * drops it on every export(), so only the adapter knows when to reissue it.
 */
export function initSchema(db: Db): void {
  db.exec(SCHEMA_SQL);
  migrate(db);
}

/**
 * Schema changes that CREATE TABLE IF NOT EXISTS cannot make.
 *
 * An existing study.db already has a `reviews` table, so adding a column to the
 * CREATE above is invisible to it -- the statement is a no-op the moment the
 * table exists. Each migration must therefore be guarded by what it observes,
 * not by a version number, so that running it twice is harmless.
 */
export function migrate(db: Db): void {
  const reviewCols = db.query<{ name: string }, []>("PRAGMA table_info(reviews)").all().map((c) => c.name);
  if (!reviewCols.includes("sentence_id")) db.exec("ALTER TABLE reviews ADD COLUMN sentence_id INTEGER");
  if (!reviewCols.includes("response")) db.exec("ALTER TABLE reviews ADD COLUMN response TEXT");

  const cardCols = db.query<{ name: string }, []>("PRAGMA table_info(cards)").all().map((c) => c.name);
  if (!cardCols.includes("introduced_at")) {
    db.exec("ALTER TABLE cards ADD COLUMN introduced_at INTEGER");
    // Backfill from the review log so an existing deck's daily counts and
    // history survive: before this column, a card was introduced by its first
    // review, so that review's timestamp IS the introduction time.
    db.exec(`
      UPDATE cards SET introduced_at = (
        SELECT MIN(r.ts) FROM reviews r
         WHERE r.item_id = cards.item_id AND r.mode = cards.mode)
       WHERE introduced = 1 AND introduced_at IS NULL`);
  }
}

export function getSetting(db: Db, k: string, fallback: string): string {
  const row = db.query<{ v: string }, [string]>("SELECT v FROM settings WHERE k = ?").get(k);
  return row?.v ?? fallback;
}

export function setSetting(db: Db, k: string, v: string): void {
  db.query("INSERT INTO settings (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
}
