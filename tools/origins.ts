/**
 * Candidates for data/origins.tsv: bank words a Chinese reader is likely to
 * misread, because the kanji look like a Sino-Japanese word but the reading is
 * native (kun'yomi) or not tied to the single kanji at all (熟字訓).
 *
 *   bun tools/origins.ts kun     # 2+ kanji words, with how each one reads
 *
 * Each kanji of a word is matched against its on and kun readings from
 * data/kanji.json (KANJIDIC via jisho.org), allowing rendaku (か→が),
 * gemination (つ/く/ち/き→っ before a consonant) and okurigana. A word is
 *   on        every kanji reads on'yomi: skipped, the kanji already tell it
 *   kun       every kanji reads kun'yomi (手紙 て+がみ)
 *   mixed     some on, some kun (場所 ば+しょ, 台所 だい+どころ)
 *   jukujikun no per-kanji split exists (今日 きょう, 大人 おとな)
 * Words with okurigana (飲み物) are left out: the kana already mark them as
 * native. The output is a starting list; data/origins.tsv is written and checked by hand.
 */
import { readFileSync } from "node:fs";
import { bankEntries } from "../src/bank";
import { kataToHira } from "../src/kanji";

type Info = { on: string[]; kun: string[] };
const KANJI: Record<string, Info> = JSON.parse(readFileSync(new URL("../data/kanji.json", import.meta.url), "utf8"));
const isKanji = (c: string) => /[一-鿿々]/.test(c);

const VOICE: Record<string, string> = {
  か: "が", き: "ぎ", く: "ぐ", け: "げ", こ: "ご", さ: "ざ", し: "じ", す: "ず", せ: "ぜ", そ: "ぞ",
  た: "だ", ち: "ぢ", つ: "づ", て: "で", と: "ど", は: "ば", ひ: "び", ふ: "ぶ", へ: "べ", ほ: "ぼ",
};
const HALF: Record<string, string> = { は: "ぱ", ひ: "ぴ", ふ: "ぷ", へ: "ぺ", ほ: "ぽ" };

/** Surface forms one reading can take inside a compound. */
function variants(r: string): string[] {
  const out = new Set([r]);
  const first = r[0]!;
  if (VOICE[first]) out.add(VOICE[first] + r.slice(1));
  if (HALF[first]) out.add(HALF[first] + r.slice(1));
  if (/[つくちき]$/.test(r) && r.length > 1) out.add(r.slice(0, -1) + "っ");
  if (VOICE[first] && /[つくちき]$/.test(r) && r.length > 1) out.add(VOICE[first] + r.slice(1, -1) + "っ");
  if (r.endsWith("じ")) out.add(r.slice(0, -1) + "ぢ");
  return [...out];
}

function readings(k: string): { kind: "on" | "kun"; text: string }[] {
  const info = KANJI[k];
  if (!info) return [];
  const out: { kind: "on" | "kun"; text: string }[] = [];
  for (const o of info.on) for (const v of variants(kataToHira(o).replace(/-/g, ""))) out.push({ kind: "on", text: v });
  for (const raw of info.kun) {
    const stem = raw.replace(/-/g, "").split(".")[0]!;
    const full = raw.replace(/-/g, "").replace(".", "");
    for (const s of new Set([stem, full])) for (const v of variants(s)) out.push({ kind: "kun", text: v });
  }
  return out;
}

/** All ways to read `chars` (kanji with kana between/after) as `reading`. */
function splits(chars: string[], reading: string): ("on" | "kun")[][] {
  if (chars.length === 0) return reading === "" ? [[]] : [];
  const [c, ...rest] = chars;
  if (!isKanji(c!)) {
    const h = kataToHira(c!);
    return reading.startsWith(h) ? splits(rest, reading.slice(h.length)) : [];
  }
  const out: ("on" | "kun")[][] = [];
  for (const r of readings(c === "々" ? "" : c!)) {
    if (r.text && reading.startsWith(r.text)) for (const s of splits(rest, reading.slice(r.text.length))) out.push([r.kind, ...s]);
  }
  return out;
}

function classify(expression: string, reading: string): "on" | "kun" | "mixed" | "jukujikun" | null {
  const chars = [...expression];
  // Only all-kanji words: okurigana (飲み物) already says "native word".
  if (chars.length < 2 || !chars.every(isKanji) || chars.includes("々")) return null;
  if (!chars.every((c) => KANJI[c])) return null; // a kanji outside N5/N4 data: can't tell
  const all = splits(chars, kataToHira(reading));
  if (all.length === 0) return "jukujikun";
  if (all.some((s) => s.every((k) => k === "on"))) return "on";
  if (all.some((s) => s.every((k) => k === "kun"))) return "kun";
  return "mixed";
}

if (process.argv[2] === "kun") {
  const seen = new Set<string>();
  const read = (f: string) => readFileSync(new URL("../data/" + f, import.meta.url), "utf8");
  {
    for (const e of bankEntries({ n5: read("n5.csv"), n4: read("n4.csv"), wordCorrections: read("word-corrections.csv") })) {
      const level = e.level;
      for (const expression of e.expression.split("; ")) {
        const reading = e.reading.split("; ")[0]!.replace(/\s*\(する\)$/, "").replace(/する$/, "");
        const k = `${expression}\t${reading}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const c = classify(expression, reading);
        if (c && c !== "on") console.log([expression, reading, c, level, e.meaning].join("\t"));
      }
    }
  }
}
