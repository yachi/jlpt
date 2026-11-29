/**
 * KanjiVG stroke paths (~640 KB), split out like kanji-data.ts but loaded on
 * their own: a word's details are drawn from kanji-data alone, so the larger
 * file never holds them up.
 */
import strokesJson from "../../../data/strokes.json?raw";

/** kanji -> SVG path `d` strings in stroke order, viewBox 0 0 109 109. */
export const strokes: Readonly<Record<string, string[]>> = JSON.parse(strokesJson);
