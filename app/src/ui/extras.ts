/**
 * Extra lines on a revealed word: the reading in romaji, the meaning in Hong
 * Kong Cantonese, the memory hint and the word's origin. Display only; none changes what is
 * asked or graded.
 */
import cantoneseTsv from "../../../data/cantonese.tsv?raw";
import mnemonicsTsv from "../../../data/mnemonics.tsv?raw";
import originsTsv from "../../../data/origins.tsv?raw";
import { parseCantonese, cantoneseFor, questionCantonese, type QuestionCantonese } from "../../../src/cantonese";
import { parseMnemonics, mnemonicFor } from "../../../src/mnemonics";
import { parseOrigins, originFor } from "../../../src/origins";
import { kanaToRomaji } from "../../../src/romaji";
import { getSetting } from "../../../src/schema";
import type { Question } from "../../../src/quiz";
import type { Db } from "../../../src/sqlite";
import type { RevealExtras } from "./dom";

/** settings keys (app-only, so `app_` prefixed like the others). */
export const APP_ROMAJI_KEY = "app_show_romaji";
export const APP_CANTONESE_KEY = "app_show_cantonese";
export const APP_MNEMONIC_KEY = "app_show_mnemonic";
export const APP_ORIGIN_KEY = "app_show_origin";

let index: ReturnType<typeof parseCantonese> | null = null;
let mnemonics: ReturnType<typeof parseMnemonics> | null = null;
let origins: ReturnType<typeof parseOrigins> | null = null;

/** ； reads as two wide gaps between short senses on a phone; a slash is compact. */
const formatYue = (s: string | undefined): string | undefined => s?.replaceAll("；", " / ");

export function revealExtras(db: Db): RevealExtras {
  const showRomaji = getSetting(db, APP_ROMAJI_KEY, "1") === "1";
  const showYue = getSetting(db, APP_CANTONESE_KEY, "1") === "1";
  const showHint = getSetting(db, APP_MNEMONIC_KEY, "1") === "1";
  const showOrigin = getSetting(db, APP_ORIGIN_KEY, "1") === "1";
  return {
    mnemonic: (expression, reading) => {
      if (!showHint) return null;
      mnemonics ??= parseMnemonics(mnemonicsTsv);
      return mnemonicFor(mnemonics, expression, reading) ?? null;
    },
    origin: (expression, reading) => {
      if (!showOrigin) return null;
      origins ??= parseOrigins(originsTsv);
      return originFor(origins, expression, reading) ?? null;
    },
    romaji: (reading) => showRomaji ? kanaToRomaji(reading) : null,
    cantonese: (expression, reading) => {
      if (!showYue) return null;
      index ??= parseCantonese(cantoneseTsv);
      return formatYue(cantoneseFor(index, expression, reading)) ?? null;
    },
  };
}

/**
 * Cantonese glosses shown WHILE a question is open (display only; follows the
 * `app_show_cantonese` toggle, default on). Delegates mode rules to
 * questionCantonese(): production prompt and meaning/listening choices only,
 * never reading or teach cards, and never memory hints.
 */
export function questionCantoneseFor(db: Db, q: Question): QuestionCantonese {
  if (getSetting(db, APP_CANTONESE_KEY, "1") !== "1") return {};
  index ??= parseCantonese(cantoneseTsv);
  const raw = questionCantonese(index, q);
  return {
    ...(raw.prompt ? { prompt: formatYue(raw.prompt) } : {}),
    ...(raw.choices ? { choices: raw.choices.map(formatYue) } : {}),
  };
}
