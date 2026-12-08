/**
 * Hong Kong Cantonese glosses for the word bank (data/cantonese.tsv).
 *
 * Keyed by the CSV's own expression + reading, not by item id: ids follow
 * insert order, and a gloss file keyed to them would silently mislabel words
 * after any list change. The file is display-only, so it is not seeded into
 * study.db and changing it never touches progress.
 */
export type CantoneseIndex = ReadonlyMap<string, string>;

const key = (expression: string, reading: string) => `${expression}\t${reading}`;

export function parseCantonese(tsv: string): CantoneseIndex {
  const out = new Map<string, string>();
  for (const line of tsv.split("\n").slice(1)) {
    const [expression, reading, yue] = line.replace(/\r$/, "").split("\t");
    if (expression === undefined || reading === undefined || !yue) continue;
    out.set(key(expression, reading), yue);
  }
  return out;
}

export function cantoneseFor(index: CantoneseIndex, expression: string, reading: string): string | undefined {
  return index.get(key(expression, reading));
}

/**
 * The Cantonese gloss for a Question.reveal ("expr【reading】— meaning", maybe
 * followed by sentence lines): matches the same head format used by
 * mnemonicForReveal().
 */
export function cantoneseForReveal(index: CantoneseIndex, reveal: string): string | undefined {
  const m = reveal.split("\n")[0]!.match(/^(.+?)【(.+?)】— /);
  return m ? cantoneseFor(index, m[1]!, m[2]!) : undefined;
}

export interface QuestionCantonese {
  /** Target word's Cantonese under the English prompt (production only). */
  prompt?: string;
  /** Parallel to Question.choices: each choice's own source item's Cantonese (meaning & listening only). */
  choices?: (string | undefined)[];
}

/**
 * What Cantonese glosses to display while a question is open (display only;
 * never a memory hint/mnemonic).
 *
 *   - production: target word's Cantonese under the English prompt, so an
 *     imprecise English gloss (e.g. "there" vs "over there") still lands in the
 *     learner's native language.
 *   - meaning & listening: each choice's Cantonese from its OWN bank item via
 *     `choiceItems`, never from the target word.
 *   - reading & teachFirst: nothing. On `reading`, a gloss for a homograph
 *     such as 開く (あく vs ひらく) can leak which reading is expected; teach
 *     cards already show the Cantonese gloss in the reveal block.
 *   - production whose gloss contains the kanji expression: nothing, because
 *     checkAnswer() accepts the expression, so the gloss would show an answer.
 *   - meaning on a kanji word: nothing. The prompt shows the kanji and the
 *     Cantonese gloss often repeats it (新しい → 新嘅), so the right choice is
 *     found by matching a character, not by knowing the word. Listening shows
 *     no kanji, so it keeps the glosses.
 */
export function questionCantonese(
  index: CantoneseIndex,
  q: {
    mode: string;
    teachFirst?: boolean;
    reveal: string;
    prompt?: string;
    choiceItems?: readonly { expression: string; reading: string }[];
  },
): QuestionCantonese {
  if (q.teachFirst || q.mode === "reading") return {};
  if (q.mode === "meaning" && /\p{Script=Han}/u.test(q.prompt ?? "")) return {};
  if (q.mode === "production") {
    const prompt = cantoneseForReveal(index, q.reveal);
    // checkAnswer() accepts the expression itself, so a gloss that contains it
    // (社長 → 社長；公司老闆) shows a correct answer on screen.
    const forms = q.reveal.split("【")[0]!.split(/;\s*/);
    if (prompt && forms.some((f) => /\p{Script=Han}/u.test(f) && prompt.includes(f))) return {};
    return prompt ? { prompt } : {};
  }
  if ((q.mode === "meaning" || q.mode === "listening") && q.choiceItems?.length) {
    return { choices: q.choiceItems.map((it) => cantoneseFor(index, it.expression, it.reading)) };
  }
  return {};
}
