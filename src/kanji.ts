/**
 * Kanji details for a revealed word: what each kanji means and how it is read,
 * which other bank words share it, and which bank words are easy to mix it up
 * with. Data is built offline by tools/jisho.ts (data/kanji.json,
 * data/related.json); this file only reads it, with no I/O, so the CLI, the
 * tests and the Android bundle share one set of rules.
 *
 * Display only: nothing here changes what is asked or how it is graded.
 */

/** One kanji, as tools/jisho.ts KanjiInfo writes it to data/kanji.json. */
export interface KanjiInfo {
  meaning: string;
  strokes: number;
  /** On'yomi in katakana. */
  on: string[];
  /** Kun'yomi as KANJIDIC2 writes them: "た.べる" (dot = okurigana), "ひと-" (prefix), "-がわ" (suffix). */
  kun: string[];
  radical: { symbol: string; meaning: string } | null;
  parts: string[];
  jlpt: string;
  /** "word|reading|meaning", bank or not. */
  examples: string[];
}

export type KanjiIndex = Readonly<Record<string, KanjiInfo>>;

/** A linked bank word in data/related.json: expression, reading, short meaning. */
export interface Link { e: string; r: string; m: string; why?: string; tip?: string }

export interface Related { family?: Record<string, Link[]>; confuse?: Link[] }
export type RelatedIndex = Readonly<Record<string, Related>>;

/** The same keying as data/cantonese.tsv and mnemonics.tsv: the CSV's own expression + reading. */
export const wordKey = (expression: string, reading: string) => `${expression}\t${reading}`;

/**
 * The kanji of a word, in order, each once. 々 and 〆 are marks, not kanji
 * with a meaning of their own, and tools/jisho.ts skips them the same way, so
 * every character this returns has a data/kanji.json entry.
 */
export function kanjiOf(expression: string): string[] {
  return [...new Set([...expression].filter((c) => /\p{Script=Han}/u.test(c) && c !== "々" && c !== "〆"))];
}

export const kataToHira = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * A kun reading split for display. KANJIDIC2's dot marks where the kanji ends
 * and the okurigana begins, which is exactly what a learner needs to see: in
 * た.べる only た is the kanji. A hyphen marks a prefix (ひと-) or suffix (-がわ)
 * use; it is kept as "affix" rather than drawn, since a bare "-" reads as a typo.
 */
export interface KunParts { stem: string; okurigana: string; affix: "prefix" | "suffix" | null }

export function splitKun(kun: string): KunParts {
  const affix = kun.endsWith("-") ? "prefix" : kun.startsWith("-") ? "suffix" : null;
  const bare = kun.replace(/^-|-$/g, "");
  const dot = bare.indexOf(".");
  return dot < 0 ? { stem: bare, okurigana: "", affix } : { stem: bare.slice(0, dot), okurigana: bare.slice(dot + 1), affix };
}

/** Plain-text kun reading: た.べる -> た(べる), ひと- -> ひと〜, -がわ -> 〜がわ. */
export function kunText(kun: string): string {
  const k = splitKun(kun);
  const core = k.okurigana ? `${k.stem}(${k.okurigana})` : k.stem;
  return k.affix === "prefix" ? `${core}〜` : k.affix === "suffix" ? `〜${core}` : core;
}

/**
 * The readings worth showing: KANJIDIC2 lists every historical reading (食 has
 * は.む; 生 has a dozen kun). A row on a phone has room for a few, and the
 * first entries are the common ones, so the rest are cut rather than wrapped.
 * Readings that differ only by okurigana (く.う / く.らう), or only by where the
 * dot falls (う.まれる / うま.れる), collapse into the first. Kun readings come
 * back as KANJIDIC2 writes them, for splitKun() or kunText().
 */
export function readingsFor(info: KanjiInfo, maxOn = 3, maxKun = 3): { on: string[]; kun: string[] } {
  const kun: string[] = [];
  const seen = new Set<string>();
  for (const r of info.kun) {
    const p = splitKun(r);
    const ids = [`${p.affix ?? ""}${p.stem}`, `${p.affix ?? ""}${p.stem}${p.okurigana}`];
    if (ids.some((id) => seen.has(id))) continue;
    for (const id of ids) seen.add(id);
    kun.push(r);
  }
  return { on: info.on.slice(0, maxOn), kun: kun.slice(0, maxKun) };
}

/** A family word, marked with whether the learner has met it. */
export interface FamilyWord extends Link { known: boolean }

/**
 * Other bank words sharing `kanji`, for the word `expression`【`reading`】.
 * Known words first (a known word is an anchor the new kanji can hang on),
 * then the file's own order; the same spelling under another reading
 * (一日 いちにち / ついたち) stays, since telling those apart is the point.
 */
export function familyFor(related: RelatedIndex, expression: string, reading: string, kanji: string,
  known: ReadonlySet<string>, max = 4): FamilyWord[] {
  const seen = new Set<string>([wordKey(expression, reading)]);
  const out: FamilyWord[] = [];
  for (const l of related[wordKey(expression, reading)]?.family?.[kanji] ?? []) {
    const k = wordKey(l.e, l.r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...l, known: known.has(k) });
  }
  // Array.prototype.sort is stable, so the file order survives within each group.
  return out.sort((a, b) => Number(b.known) - Number(a.known)).slice(0, max);
}

/** Why two words get mixed up, short enough for a chip: Chinese label + English. */
export interface Why { kind: "same" | "near" | "shape"; zh: string; en: string }

export function whyLabel(why: string | undefined): Why {
  if (why === "same sound") return { kind: "same", zh: "同音", en: "same sound" };
  if (why === "almost the same sound") return { kind: "near", zh: "音近", en: "almost the same sound" };
  const m = why?.match(/^(.+) looks like (.+)$/);
  if (m) return { kind: "shape", zh: "字形近", en: `${m[1]} looks like ${m[2]}` };
  return { kind: "near", zh: "易混", en: why ?? "" };
}

/**
 * Hand-written notes on telling a pair apart (data/confusion-tips.tsv: the
 * word, then the word it is confused with, then the note), laid onto the
 * matching data/related.json links as `tip`. Kept apart from related.json
 * because tools/jisho.ts rewrites that file; a row with no matching link is
 * dropped, since the panel only ever shows linked words.
 */
export function withTips(related: RelatedIndex, tsv: string): RelatedIndex {
  const out: Record<string, Related> = { ...related };
  for (const line of tsv.split(/\r?\n/).slice(1)) {
    const [e, r, oe, or, tip] = line.split("\t");
    if (!e || !r || !oe || !or || !tip) continue;
    const entry = out[wordKey(e, r)];
    if (!entry?.confuse?.some((l) => l.e === oe && l.r === or)) continue;
    out[wordKey(e, r)] = { ...entry, confuse: entry.confuse.map((l) => (l.e === oe && l.r === or ? { ...l, tip: tip.trim() } : l)) };
  }
  return out;
}

export interface Confusion extends Link { why: string; label: Why }

/**
 * Bank words easy to mix up with this one, at most `max`. The builder writes
 * them most-confusable first (same sound, then near sound, then look-alike
 * kanji), so the cut keeps the strongest.
 */
export function confusionsFor(related: RelatedIndex, expression: string, reading: string, max = 3): Confusion[] {
  return (related[wordKey(expression, reading)]?.confuse ?? []).slice(0, max)
    .map((l) => ({ ...l, why: l.why ?? "", label: whyLabel(l.why) }));
}

/**
 * Common words with this kanji from outside the word bank (jisho's examples),
 * at most `max`. Readings come back in hiragana: jisho gives on'yomi examples
 * in katakana, which would read as loanwords. Words already in the bank, or
 * already on screen, are dropped: they are shown as family, with their gloss.
 */
export function examplesOutside(info: KanjiInfo, inBank: (expression: string) => boolean,
  skip: ReadonlySet<string> = new Set(), max = 2): Link[] {
  const out: Link[] = [];
  for (const x of info.examples) {
    const [e = "", r = "", m = ""] = x.split("|");
    if (!e || inBank(e) || skip.has(e) || out.some((o) => o.e === e)) continue;
    out.push({ e, r: kataToHira(r), m });
    if (out.length >= max) break;
  }
  return out;
}

/** Where a KanjiVG stroke starts ("M52.75,10.5c..."), for its stroke number. */
export function strokeStart(d: string): { x: number; y: number } | null {
  const m = d.match(/^\s*[Mm]\s*(-?[\d.]+)[\s,]*(-?[\d.]+)/);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}
