/**
 * An example sentence under a REVEALED word: Japanese, English, and a small
 * ▶ that speaks it.
 *
 * Self-contained on purpose: study.ts appends it after revealBlock() and
 * nothing else depends on it, so other panels under the reveal stay
 * independent of it.
 *
 * Callers only use it where the answer is already on screen -- the teach card
 * and the feedback after an answer. While a question is open a sentence could
 * give the answer away (a reading card's kanji is in it; a meaning card's
 * English translation names it), so there is deliberately no "question" entry.
 *
 * Which sentence: src/sentences.ts exampleSentence() -- one whose other words
 * the learner already knows, else the shortest. Display only; nothing here
 * changes what is asked or graded.
 */
import { exampleSentence } from "../../../src/sentences";
import { getSetting } from "../../../src/schema";
import { h } from "./dom";
import type { Ctx } from "./context";

/** settings key (app-only, `app_` prefixed like the other Word details). */
export const APP_EXAMPLE_KEY = "app_show_example";

/** Same rate as study.ts: the CLI plays at -10%. */
const RATE = 0.9;

export interface ExampleFor {
  itemId: number;
  /**
   * Set when the card's stimulus WAS a sentence: its reveal already shows that
   * sentence and its translation, and a second one would only crowd it.
   */
  sentenceId?: number;
}

export function exampleBlock(ctx: Ctx, q: ExampleFor): HTMLElement | null {
  if (q.sentenceId !== undefined) return null;
  if (getSetting(ctx.db, APP_EXAMPLE_KEY, "1") !== "1") return null;
  const s = exampleSentence(ctx.db, q.itemId);
  if (!s) return null;
  // No ▶ without a voice: a button that plays nothing reads as broken.
  const play = ctx.audio.ok
    ? h("button", { class: "example-play", type: "button", "aria-label": "Play the example sentence",
        onclick: async () => {
          const ok = await ctx.platform.speak(s.ja, { rate: RATE }).catch(() => false);
          // Same contract as study.ts say(): a failed speak downgrades the
          // session, so listening cards are skipped rather than served silent.
          if (!ok) { ctx.audio.ok = false; ctx.toast("No Japanese voice played", "error"); }
        } }, "▶")
    : null;
  return h("div", { class: "example", "data-sentence-id": String(s.id) },
    play,
    h("div", { class: "example-text" },
      h("p", { class: "example-ja jp", lang: "ja" }, s.ja),
      h("p", { class: "example-en", lang: "en" }, s.en)));
}
