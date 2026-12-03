/**
 * Extra lines on a revealed word: the reading in romaji, the meaning in Hong
 * Kong Cantonese, the memory hint and the word's origin. Display only; none changes what is
 * asked or graded.
 */
import cantoneseTsv from "../../../data/cantonese.tsv?raw";
import mnemonicsTsv from "../../../data/mnemonics.tsv?raw";
import originsTsv from "../../../data/origins.tsv?raw";
import { parseCantonese, cantoneseFor } from "../../../src/cantonese";
import { parseMnemonics, mnemonicFor } from "../../../src/mnemonics";
import { parseOrigins, originFor } from "../../../src/origins";
import { kanaToRomaji } from "../../../src/romaji";
import { getSetting } from "../../../src/schema";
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
      // ； reads as two wide gaps between short senses on a phone; a slash is compact.
      return cantoneseFor(index, expression, reading)?.replaceAll("；", " / ") ?? null;
    },
  };
}
