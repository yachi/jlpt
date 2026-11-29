/**
 * Build-time word and kanji data from jisho.org (via unofficial-jisho-api) and
 * KanjiVG. Run on a developer machine; the app never talks to the network.
 *
 *   bun tools/jisho.ts fetch     # words + kanji pages + jlpt-n4 listing + KanjiVG strokes, cached
 *   bun tools/jisho.ts build     # cache -> data/kanji.json, data/strokes.json, data/related.json, data/jisho-check.md
 *
 * Everything fetched is cached under .cache/jisho/ (raw responses, never
 * shipped), so `build` is offline and repeatable and a second `fetch` only asks
 * for what is missing. jisho.org has no official API and asks to be treated
 * gently: requests go one at a time, at most one per JISHO_DELAY_MS (1100 ms),
 * with backoff on errors.
 *
 * Sources and licences (credited in data/CREDITS.md and the app's About):
 *   jisho.org word search -> JMdict / EDRDG, CC BY-SA 4.0
 *   jisho.org kanji pages -> KANJIDIC2 / EDRDG, CC BY-SA 4.0
 *   KanjiVG stroke paths  -> Ulrich Apel, CC BY-SA 3.0
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import JishoAPI from "unofficial-jisho-api";
import { parseCsv } from "../src/bank";

const jisho = new JishoAPI();
const ROOT = new URL("../", import.meta.url);
const CACHE = new URL(".cache/jisho/", ROOT);
const DATA = new URL("data/", ROOT);
const DELAY = Number(process.env.JISHO_DELAY_MS ?? 1100);
const UA = "jlpt-study-build-tool (offline flashcards; one request at a time)";

for (const d of ["words", "kanji", "n4list", "kanjivg"]) mkdirSync(new URL(d + "/", CACHE), { recursive: true });

// ---------------------------------------------------------------- bank

export interface BankWord { level: "N5" | "N4"; expression: string; reading: string; meaning: string; tags: string }

export function bankWords(): BankWord[] {
  const out: BankWord[] = [];
  for (const level of ["N5", "N4"] as const) {
    const rows = parseCsv(readFileSync(new URL(level.toLowerCase() + ".csv", DATA), "utf8"));
    for (const r of rows.slice(1)) {
      if (!r[0]) continue;
      out.push({ level, expression: r[0], reading: r[1] ?? "", meaning: r[2] ?? "", tags: r[3] ?? "" });
    }
  }
  return out;
}

const isHan = (c: string) => /\p{Script=Han}/u.test(c) && c !== "々" && c !== "〆";
export const kanjiOf = (s: string) => [...s].filter(isHan);

/** The search term for a bank word: its expression without ～ placeholders. */
const term = (w: BankWord) => w.expression.replace(/[～~]/g, "").trim() || w.reading;

// ---------------------------------------------------------------- fetch

const fileKey = (s: string) => [...s].map((c) => c.codePointAt(0)!.toString(16)).join("-");
let last = 0;

async function politeGet(url: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const wait = last + DELAY - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    last = Date.now();
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (res.ok) return await res.text();
      if (res.status === 404) return "";
      throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (attempt >= 4) throw e;
      const back = 2000 * 2 ** attempt;
      console.error(`  ${url}: ${(e as Error).message}, retry in ${back / 1000}s`);
      await Bun.sleep(back);
    }
  }
}

async function cached(dir: string, name: string, url: string): Promise<string> {
  const f = new URL(`${dir}/${name}`, CACHE);
  if (existsSync(f)) return readFileSync(f, "utf8");
  const body = await politeGet(url);
  writeFileSync(f, body);
  return body;
}

async function fetchAll(): Promise<void> {
  const words = bankWords();
  const kanji = [...new Set(words.flatMap((w) => kanjiOf(w.expression)))];
  const terms = [...new Set(words.map(term))];

  // KanjiVG is GitHub raw, not jisho: fetch it alongside, a few at a time.
  const kvg = (async () => {
    const todo = kanji.filter((k) => !existsSync(new URL(`kanjivg/${fileKey(k)}.svg`, CACHE)));
    for (let i = 0; i < todo.length; i += 6) {
      await Promise.all(todo.slice(i, i + 6).map(async (k) => {
        const hex = k.codePointAt(0)!.toString(16).padStart(5, "0");
        const res = await fetch(`https://raw.githubusercontent.com/KanjiVG/kanjivg/master/kanji/${hex}.svg`);
        writeFileSync(new URL(`kanjivg/${fileKey(k)}.svg`, CACHE), res.ok ? await res.text() : "");
      }));
    }
    console.log(`kanjivg: ${kanji.length} kanji cached`);
  })();

  // The JLPT N4 listing on jisho (JMdict-based tags from Jonathan Waller's lists).
  for (let page = 1; page < 80; page++) {
    const body = await cached("n4list", `${page}.json`,
      `https://jisho.org/api/v1/search/words?keyword=${encodeURIComponent("#jlpt-n4")}&page=${page}`);
    const n = (JSON.parse(body || '{"data":[]}').data ?? []).length;
    if (n === 0) break;
    if (page % 10 === 0) console.log(`n4 listing: page ${page}`);
  }

  let i = 0;
  for (const k of kanji) {
    await cached("kanji", `${fileKey(k)}.html`, jisho.getUriForKanjiSearch(k));
    if (++i % 100 === 0) console.log(`kanji: ${i}/${kanji.length}`);
  }
  i = 0;
  for (const t of terms) {
    await cached("words", `${fileKey(t)}.json`, jisho.getUriForPhraseSearch(t));
    if (++i % 100 === 0) console.log(`words: ${i}/${terms.length}`);
  }
  await kvg;
  console.log(`done: ${terms.length} words, ${kanji.length} kanji`);
}

// ---------------------------------------------------------------- build

export interface KanjiInfo {
  /** English meaning(s) from KANJIDIC2. */
  meaning: string;
  strokes: number;
  on: string[];
  kun: string[];
  radical: { symbol: string; meaning: string } | null;
  /** Components (jisho's "parts"), radical included. */
  parts: string[];
  /** JLPT level as jisho has it ("N5".."N1"), or "". */
  jlpt: string;
  /** A few common words using it (jisho's on/kun examples), bank or not: "word|reading|meaning". */
  examples: string[];
}

function readCache(dir: string, name: string): string | null {
  const f = new URL(`${dir}/${name}`, CACHE);
  return existsSync(f) ? readFileSync(f, "utf8") : null;
}

/** KanjiVG SVG -> stroke paths in drawing order (the only part the app needs). */
export function kanjivgPaths(svg: string): string[] {
  const out: string[] = [];
  // Stroke paths live in the StrokePaths group, ids kvg:XXXXX-sN, in order.
  for (const m of svg.matchAll(/<path[^>]*\bid="kvg:[0-9a-f]+-s(\d+)"[^>]*\bd="([^"]+)"/g)) out[Number(m[1]) - 1] = m[2]!;
  return out.filter(Boolean);
}

const kataToHira = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

const VOWEL: Record<string, string> = {};
for (const [v, row] of Object.entries({
  a: "あかさたなはまやらわがざだばぱゃ", i: "いきしちにひみりぎじぢびぴ", u: "うくすつぬふむゆるぐずづぶぷゅ",
  e: "えけせてねへめれげぜでべぺ", o: "おこそとのほもよろをごぞどぼぽょ",
})) for (const c of row) VOWEL[c] = v;
const LONG: Record<string, string> = { a: "あ", i: "い", u: "う", e: "えい", o: "おう" };

/**
 * Kana-level confusability: the same word but for one slip a learner hears or
 * writes wrong, vowel length (おばさん/おばあさん), a small っ (きて/きって) or
 * voicing (かき/かぎ). Compared on a skeleton with all three removed.
 */
export function skeleton(kana: string): string {
  const s = [...kataToHira(kana).replace(/[ー～~]/g, "").normalize("NFD").replace(/[\u3099\u309A]/g, "").normalize("NFC").replace(/っ/g, "").replace(/[ゃゅょぁぃぅぇぉ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 1))];
  const out: string[] = [];
  for (const c of s) {
    const p = out[out.length - 1];
    const v = p ? VOWEL[p] : undefined;
    if (v && LONG[v]!.includes(c)) continue;
    out.push(c);
  }
  return out.join("");
}

export function nearReading(a: string, b: string): boolean {
  if (kataToHira(a) === kataToHira(b)) return false;
  return skeleton(a) === skeleton(b);
}

async function build(): Promise<void> {
  const words = bankWords();
  const kanjiList = [...new Set(words.flatMap((w) => kanjiOf(w.expression)))];

  // ---- kanji.json + strokes.json
  const kanji: Record<string, KanjiInfo> = {};
  const strokes: Record<string, string[]> = {};
  let missingK = 0, missingS = 0;
  for (const k of kanjiList) {
    const html = readCache("kanji", `${fileKey(k)}.html`);
    if (html) {
      const r = jisho.parseKanjiPageHtml(html, k);
      if (r.found) {
        kanji[k] = {
          meaning: r.meaning, strokes: Number(r.strokeCount) || 0,
          on: r.onyomi ?? [], kun: r.kunyomi ?? [],
          radical: r.radical ? { symbol: r.radical.symbol, meaning: r.radical.meaning } : null,
          parts: r.parts ?? [], jlpt: r.jlptLevel ?? "",
          // Proper nouns (provinces, games, calendar terms) teach nothing at N4.
          examples: [...(r.onyomiExamples ?? []).filter((x) => x.example !== k && plainExample(x.meaning)).slice(0, 2),
            ...(r.kunyomiExamples ?? []).filter((x) => x.example.length > 1 && plainExample(x.meaning)).slice(0, 2)]
            .map((x) => `${x.example}|${x.reading}|${shortMeaning(x.meaning)}`),
        };
      } else missingK++;
    } else missingK++;
    const svg = readCache("kanjivg", `${fileKey(k)}.svg`);
    const paths = svg ? kanjivgPaths(svg) : [];
    if (paths.length) strokes[k] = paths; else missingS++;
  }
  writeFileSync(new URL("kanji.json", DATA), JSON.stringify(sortKeys(kanji)) + "\n");
  writeFileSync(new URL("strokes.json", DATA), JSON.stringify(sortKeys(strokes)) + "\n");
  console.log(`kanji.json: ${Object.keys(kanji).length} (${missingK} missing); strokes.json: ${Object.keys(strokes).length} (${missingS} missing)`);

  // ---- related.json: kanji families and confusions, bank words only, so
  // every link points at a word the app can teach.
  const wkey = (w: BankWord) => `${w.expression}\t${w.reading}`;
  const byKanji = new Map<string, BankWord[]>();
  for (const w of words) for (const k of new Set(kanjiOf(w.expression))) {
    if (!byKanji.has(k)) byKanji.set(k, []);
    byKanji.get(k)!.push(w);
  }
  const byReading = new Map<string, BankWord[]>();
  for (const w of words) {
    const r = kataToHira(w.reading);
    if (!byReading.has(r)) byReading.set(r, []);
    byReading.get(r)!.push(w);
  }
  // Look-alike kanji: the same number of components, at least two of them
  // shared and substantive, one differing at most on each side, and stroke
  // counts within one (待/持, 未/末, 治/始). jisho's parts are radical-level,
  // so a shared 一 or 口 alone says nothing about how two kanji look.
  const TINY = new Set([..."一丨丶ノ乙亅二亠人儿入八冂冖冫几凵刀力勹匕匚十卜卩厂厶又口ハマヨ｜"]);
  const lookAlike = new Map<string, string[]>();
  for (const a of kanjiList) {
    const A = kanji[a]; if (!A || A.parts.length < 2) continue;
    const res: [string, number][] = [];
    for (const b of kanjiList) {
      if (a === b) continue;
      const B = kanji[b]; if (!B || B.parts.length !== A.parts.length) continue;
      if (Math.abs(A.strokes - B.strokes) > 1) continue;
      const shared = A.parts.filter((p) => B.parts.includes(p) && p !== a && p !== b);
      if (shared.filter((p) => !TINY.has(p)).length < 1 || shared.length < 2) continue;
      if (A.parts.length - shared.length > 1) continue;
      res.push([b, shared.length * 2 - Math.abs(A.strokes - B.strokes)]);
    }
    res.sort((x, y) => y[1] - x[1]);
    if (res.length) lookAlike.set(a, res.slice(0, 2).map(([b]) => b));
  }

  type Link = { e: string; r: string; m: string; why?: string };
  const link = (w: BankWord, why?: string): Link => ({ e: w.expression, r: w.reading, m: shortMeaning(w.meaning), ...(why ? { why } : {}) });
  const related: Record<string, { family?: Record<string, Link[]>; confuse?: Link[] }> = {};
  let nFam = 0, nConf = 0;
  for (const w of words) {
    const entry: { family?: Record<string, Link[]>; confuse?: Link[] } = {};
    for (const k of new Set(kanjiOf(w.expression))) {
      const fam = (byKanji.get(k) ?? []).filter((o) => wkey(o) !== wkey(w)).slice(0, 6).map((o) => link(o));
      if (fam.length) (entry.family ??= {})[k] = fam;
    }
    const confuse: Link[] = [];
    const seen = new Set([wkey(w)]);
    const add = (o: BankWord, why: string) => { if (!seen.has(wkey(o)) && confuse.length < 4) { seen.add(wkey(o)); confuse.push(link(o, why)); } };
    for (const o of byReading.get(kataToHira(w.reading)) ?? []) add(o, "same sound");
    for (const o of words) if (nearReading(w.reading, o.reading)) add(o, "almost the same sound");
    for (const k of kanjiOf(w.expression)) for (const b of lookAlike.get(k) ?? []) {
      const o = (byKanji.get(b) ?? []).find((x) => x.expression.length <= 3);
      if (o) add(o, `${b} looks like ${k}`);
    }
    if (confuse.length) { entry.confuse = confuse; nConf++; }
    if (entry.family) nFam++;
    if (entry.family || entry.confuse) related[wkey(w)] = entry;
  }
  writeFileSync(new URL("related.json", DATA), JSON.stringify(sortKeys(related)) + "\n");
  console.log(`related.json: ${nFam} words with a family, ${nConf} with confusions`);

  // ---- jisho-check.md: cross-check the bank against JMdict via jisho.
  writeFileSync(new URL("jisho-check.md", DATA), checkReport(words));
  console.log("jisho-check.md written");
}

/** The first sense, split at a comma or semicolon outside brackets, notes like "-- humble --" dropped. */
function shortMeaning(m: string): string {
  let depth = 0, cut = m.length;
  for (let i = 0; i < m.length; i++) {
    const c = m[i]!;
    if (c === "(" || c === "（") depth++;
    else if ((c === ")" || c === "）") && depth) depth--;
    else if ((c === "," || c === ";") && !depth) { cut = i; break; }
  }
  const first = m.slice(0, cut).replace(/--.*?--/g, "").trim() || m.trim();
  return first.length > 40 ? first.slice(0, 39) + "…" : first;
}

const plainExample = (m: string) => !/^[A-Z]/.test(m) && !/\b(province|calendar|sexagenary|video game|Buddhis|era\b)/i.test(m);

function sortKeys<T>(o: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

interface JishoEntry { slug: string; is_common: boolean; jlpt: string[]; japanese: { word?: string; reading?: string }[] }

function checkReport(words: BankWord[]): string {
  const lines: string[] = [];
  const noMatch: string[] = [], readingOnlyOther: string[] = [], levelDiff: string[] = [];
  const bankSet = new Set(words.map((w) => `${w.expression}\t${kataToHira(w.reading)}`));
  const alts = (s: string) => s.split(/[;；]\s*/).map((x) => x.replace(/[～~]/g, "").replace(/\(.*?\)|（.*?）/g, "").trim()).filter(Boolean);
  const isKana = (s: string) => /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(s);
  const odd: string[] = [];
  for (const w of words) {
    if (!w.reading.trim()) { odd.push(`${w.level} ${w.expression}: empty reading`); continue; }
    if (isKana(w.expression) && !isKana(w.reading.replace(/[;；\s～~]/g, ""))) odd.push(`${w.level} ${w.expression}【${w.reading}】: expression and reading look swapped`);
    const body = readCache("words", `${fileKey(term(w))}.json`);
    if (!body) { noMatch.push(`${w.level} ${w.expression}【${w.reading}】 (not fetched)`); continue; }
    const data: JishoEntry[] = JSON.parse(body).data ?? [];
    const exprs = alts(w.expression);
    const rds = alts(w.reading).flatMap((r) => [kataToHira(r), kataToHira(r).replace(/(.)する$/, "$1")]);
    const kanaWord = exprs.every(isKana);
    const fits = (j: { word?: string; reading?: string }) => rds.includes(kataToHira(j.reading ?? ""))
      && (kanaWord || exprs.includes(j.word ?? "") || exprs.map((e) => e.replace(/する$/, "")).includes(j.word ?? ""));
    // Several entries can fit a kana word (ああ is four JMdict entries): take
    // the one at the bank's level if any, then a common one, then the first.
    const fitting = data.filter((d) => d.japanese.some(fits));
    const hit = fitting.find((d) => d.jlpt.includes(`jlpt-${w.level.toLowerCase()}`)) ?? fitting.find((d) => d.is_common) ?? fitting[0];
    if (!hit) {
      const sameWord = data.find((d) => d.japanese.some((j) => j.word && exprs.includes(j.word)));
      if (sameWord) readingOnlyOther.push(`${w.level} ${w.expression}【${w.reading}】: jisho reads ${[...new Set(sameWord.japanese.filter((j) => j.word && exprs.includes(j.word)).map((j) => j.reading))].join(" / ")}`);
      else noMatch.push(`${w.level} ${w.expression}【${w.reading}】`);
      continue;
    }
    const lv = hit.jlpt.map((t) => t.replace("jlpt-", "").toUpperCase());
    if (lv.length && !lv.includes(w.level)) levelDiff.push(`${w.level} ${w.expression}【${w.reading}】: jisho ${lv.join(", ")}`);
  }
  // jisho's N4 listing words missing from the bank entirely.
  const bankForms = new Set<string>();
  for (const w of words) for (const e of alts(w.expression)) for (const r of alts(w.reading)) {
    const rr = kataToHira(r);
    for (const [ee, rx] of [[e, rr], [e.replace(/する$/, ""), rr.replace(/(.)する$/, "$1")]] as [string, string][]) {
      bankForms.add(`${ee}\t${rx}`);
      if (isKana(ee)) bankForms.add(`*\t${rx}`);
    }
  }
  const listed: string[] = [];
  for (let page = 1; ; page++) {
    const body = readCache("n4list", `${page}.json`);
    if (!body) break;
    const data: JishoEntry[] = JSON.parse(body).data ?? [];
    if (!data.length) break;
    for (const d of data) {
      const inBank = d.japanese.some((j) => {
        const r = kataToHira(j.reading ?? "");
        return bankForms.has(`${j.word ?? j.reading}\t${r}`) || bankForms.has(`*\t${r}`);
      });
      if (!inBank) { const j = d.japanese[0]!; listed.push(`${j.word ?? j.reading}【${j.reading}】`); }
    }
  }
  lines.push("# Word bank vs jisho.org (JMdict)", "",
    "Generated by `bun tools/jisho.ts build`. A report, not a change list: the",
    "bank's word lists stay as they are (item ids and the sentence corpus are",
    "keyed to them), and a real error goes into data/gloss-corrections.csv.", "",
    `Checked ${words.length} words.`, "",
    `## Rows that look malformed (${odd.length})`, "", ...odd.map((s) => `- ${s}`), "",
    `## Same spelling, different reading on jisho (${readingOnlyOther.length})`, "", ...readingOnlyOther.map((s) => `- ${s}`), "",
    `## Not found on jisho as spelled (${noMatch.length})`, "", ...noMatch.map((s) => `- ${s}`), "",
    `## JLPT level differs from jisho's tag (${levelDiff.length})`, "",
    "jisho's tags come from Jonathan Waller's lists; neither is official (see README).", "",
    ...levelDiff.map((s) => `- ${s}`), "",
    `## On jisho's N4 list but not in the bank (${listed.length})`, "", ...listed.map((s) => `- ${s}`), "");
  return lines.join("\n");
}

const cmd = process.argv[2];
if (cmd === "fetch") await fetchAll();
else if (cmd === "build") await build();
else if (import.meta.main) { console.error("usage: bun tools/jisho.ts fetch|build"); process.exit(1); }
