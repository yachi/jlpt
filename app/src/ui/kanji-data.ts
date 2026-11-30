/**
 * The kanji and related-word tables (~630 KB of JSON), in a chunk of their own.
 *
 * Only ever reached through import() in kanji-panel.ts, so Vite splits this
 * file and its two ?raw strings into a separate chunk: startup parses none of
 * it, and the cost is paid once, after the first screen is up. ?raw plus one
 * JSON.parse, like the .tsv files in extras.ts, rather than a .json import:
 * V8 parses a JSON string faster than the same data as an object literal, and
 * the result does not depend on Vite's json options.
 */
import kanjiJson from "../../../data/kanji.json?raw";
import relatedJson from "../../../data/related.json?raw";
import tipsTsv from "../../../data/confusion-tips.tsv?raw";
import { withTips, type KanjiIndex, type RelatedIndex } from "../../../src/kanji";

export const kanji: KanjiIndex = JSON.parse(kanjiJson);
export const related: RelatedIndex = withTips(JSON.parse(relatedJson), tipsTsv);
