/**
 * Word origins (data/origins.tsv): a one-line note on where a word comes from
 * or why its kanji mislead, for the words where that is worth knowing to a
 * Cantonese reader. Most words have none; the kanji already tell them.
 *
 *   kun        all-kanji word read with native readings: 手紙 is て+がみ
 *   jukujikun  a reading of the whole word, not of each kanji: 今日 きょう
 *   false      中日異義, same characters, different meaning: 勉強, 娘
 *   wasei      和製英語, English-looking but not English: ボールペン
 *   clip       a shortened loanword: テレビ ← television
 *   source     a loanword from a language other than English: パン ← pão
 *
 * Candidates for kun/jukujikun come from tools/origins.ts; the notes were
 * drafted by Gemini (via the Antigravity CLI) and checked by hand. Display-only,
 * keyed by the CSV's expression + reading like cantonese.tsv.
 */
export type OriginKind = "kun" | "jukujikun" | "false" | "wasei" | "clip" | "source";

export interface Origin { kind: OriginKind; note: string }

export type OriginIndex = ReadonlyMap<string, Origin>;

const KINDS = new Set<string>(["kun", "jukujikun", "false", "wasei", "clip", "source"]);
const key = (expression: string, reading: string) => `${expression}\t${reading}`;

export function parseOrigins(tsv: string): OriginIndex {
  const out = new Map<string, Origin>();
  for (const line of tsv.split("\n").slice(1)) {
    const [expression, reading, kind, note] = line.replace(/\r$/, "").split("\t");
    if (!expression || !reading || !kind || !note || !KINDS.has(kind)) continue;
    out.set(key(expression, reading), { kind: kind as OriginKind, note });
  }
  return out;
}

export function originFor(index: OriginIndex, expression: string, reading: string): Origin | undefined {
  return index.get(key(expression, reading));
}

/** The label shown before a note: Chinese for the reader, English for clarity. */
export const ORIGIN_LABEL: Record<OriginKind, string> = {
  kun: "訓讀 Native reading",
  jukujikun: "熟字訓 Whole-word reading",
  false: "中日異義 False friend",
  wasei: "和製英語 Made-in-Japan English",
  clip: "縮寫 Shortened loanword",
  source: "外來語 Loanword",
};
