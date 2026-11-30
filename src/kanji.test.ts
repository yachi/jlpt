import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bankEntries } from "./bank";
import {
  confusionsFor, examplesOutside, familyFor, kanjiOf, kataToHira, kunText, readingsFor, splitKun, strokeStart,
  whyLabel, withTips, wordKey, type KanjiIndex, type KanjiInfo, type RelatedIndex,
} from "./kanji";

const data = (f: string) => readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8");
const bank = bankEntries({ n5: data("n5.csv"), n4: data("n4.csv"), wordCorrections: data("word-corrections.csv") });

describe("bundled kanji data", () => {
  const kanji: KanjiIndex = JSON.parse(data("kanji.json"));
  const strokes: Record<string, string[]> = JSON.parse(data("strokes.json"));
  const related: RelatedIndex = JSON.parse(data("related.json"));
  const bankKanji = [...new Set(bank.flatMap((w) => kanjiOf(w.expression)))];

  test("every kanji in the word bank has a kanji.json entry and stroke paths", () => {
    expect(bankKanji.length).toBeGreaterThan(700);
    expect(bankKanji.filter((k) => !kanji[k]?.meaning)).toEqual([]);
    expect(bankKanji.filter((k) => !strokes[k]?.length)).toEqual([]);
  });

  test("every stroke path starts with a moveto the panel can number", () => {
    const bad = Object.entries(strokes).flatMap(([k, ds]) => ds.filter((d) => !strokeStart(d)).map(() => k));
    expect(bad).toEqual([]);
  });

  test("every confusion-tips.tsv row lands on a related.json link", () => {
    const tsv = data("confusion-tips.tsv");
    const rows = tsv.trim().split("\n").slice(1).map((l) => l.split("\t"));
    const tipped = withTips(related, tsv);
    const missed = rows.filter(([e, r, oe, or, tip]) =>
      tipped[wordKey(e!, r!)]?.confuse?.find((l) => l.e === oe && l.r === or)?.tip !== tip);
    expect(rows.length).toBeGreaterThan(0);
    expect(missed).toEqual([]);
    expect(confusionsFor(tipped, "居る", "いる")[0]!.tip).toContain("要らない");
    // The input index is left as it was.
    expect(related[wordKey("居る", "いる")]!.confuse![0]!.tip).toBeUndefined();
  });

  test("related.json keys and links name real bank words", () => {
    const keys = new Set(bank.map((w) => wordKey(w.expression, w.reading)));
    const bad: string[] = [];
    for (const [k, v] of Object.entries(related)) {
      if (!keys.has(k)) bad.push(`key ${k}`);
      for (const l of [...Object.values(v.family ?? {}).flat(), ...(v.confuse ?? [])])
        if (!keys.has(wordKey(l.e, l.r))) bad.push(`${k} -> ${l.e} ${l.r}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("kanjiOf", () => {
  test("kanji in order, once each, without 々 or kana", () => {
    expect(kanjiOf("食べ物")).toEqual(["食", "物"]);
    expect(kanjiOf("人々")).toEqual(["人"]);
    expect(kanjiOf("一日一日")).toEqual(["一", "日"]);
    expect(kanjiOf("～中")).toEqual(["中"]);
    expect(kanjiOf("あげる")).toEqual([]);
  });
});

describe("readings", () => {
  test("splitKun marks okurigana and affixes", () => {
    expect(splitKun("た.べる")).toEqual({ stem: "た", okurigana: "べる", affix: null });
    expect(splitKun("ひと-")).toEqual({ stem: "ひと", okurigana: "", affix: "prefix" });
    expect(splitKun("-がわ")).toEqual({ stem: "がわ", okurigana: "", affix: "suffix" });
    expect(kunText("た.べる")).toBe("た(べる)");
    expect(kunText("ひと-")).toBe("ひと〜");
    expect(kunText("-がわ")).toBe("〜がわ");
    expect(kunText("やま")).toBe("やま");
  });

  test("readingsFor keeps the first few and folds okurigana variants", () => {
    const info = { on: ["ショク", "ジキ", "ア", "イ"], kun: ["く.う", "く.らう", "た.べる", "は.む"] } as KanjiInfo;
    expect(readingsFor(info)).toEqual({ on: ["ショク", "ジキ", "ア"], kun: ["く.う", "た.べる", "は.む"] });
    const sei = { on: [], kun: ["い.きる", "う.まれる", "うま.れる", "お.う", "なま", "なま-"] } as unknown as KanjiInfo;
    expect(readingsFor(sei, 3, 6).kun.map(kunText)).toEqual(["い(きる)", "う(まれる)", "お(う)", "なま", "なま〜"]);
  });

  test("kataToHira", () => expect(kataToHira("ホウショク")).toBe("ほうしょく"));
});

describe("related lookups", () => {
  const related: RelatedIndex = {
    [wordKey("食事", "しょくじ")]: {
      family: { 食: [
        { e: "食堂", r: "しょくどう", m: "cafeteria" }, { e: "食べ物", r: "たべもの", m: "food" },
        { e: "食べる", r: "たべる", m: "to eat" }, { e: "食堂", r: "しょくどう", m: "cafeteria" },
        { e: "食料品", r: "しょくりょうひん", m: "foodstuff" }, { e: "夕食", r: "ゆうしょく", m: "dinner" },
      ] },
      confuse: [
        { e: "職場", r: "しょくば", m: "workplace", why: "almost the same sound" },
        { e: "食器", r: "しょっき", m: "tableware", why: "same sound" },
        { e: "待つ", r: "まつ", m: "to wait", why: "待 looks like 持" },
        { e: "四", r: "し", m: "four", why: "same sound" },
      ],
    },
  };

  test("familyFor puts known words first, dedupes, and caps", () => {
    const known = new Set([wordKey("食べる", "たべる"), wordKey("夕食", "ゆうしょく")]);
    expect(familyFor(related, "食事", "しょくじ", "食", known).map((w) => [w.e, w.known])).toEqual([
      ["食べる", true], ["夕食", true], ["食堂", false], ["食べ物", false],
    ]);
    expect(familyFor(related, "食事", "しょくじ", "事", known)).toEqual([]);
    expect(familyFor(related, "なし", "なし", "食", known)).toEqual([]);
  });

  test("confusionsFor keeps the builder's order and labels the reason", () => {
    const c = confusionsFor(related, "食事", "しょくじ");
    expect(c.map((x) => [x.e, x.label.zh])).toEqual([["職場", "音近"], ["食器", "同音"], ["待つ", "字形近"]]);
    expect(c[2]!.label.en).toBe("待 looks like 持");
    expect(confusionsFor(related, "なし", "なし")).toEqual([]);
  });

  test("whyLabel", () => {
    expect(whyLabel("same sound")).toEqual({ kind: "same", zh: "同音", en: "same sound" });
    expect(whyLabel("almost the same sound").zh).toBe("音近");
    expect(whyLabel("未 looks like 末")).toEqual({ kind: "shape", zh: "字形近", en: "未 looks like 末" });
  });

  test("examplesOutside drops bank words and on-screen words, reads in hiragana", () => {
    const info = { examples: ["飽食|ホウショク|eating until full", "会食|カイショク|eating together",
      "食う|くう|to eat", "食堂|ショクドウ|cafeteria"] } as KanjiInfo;
    const inBank = (e: string) => e === "食堂";
    expect(examplesOutside(info, inBank, new Set(["会食"]))).toEqual([
      { e: "飽食", r: "ほうしょく", m: "eating until full" }, { e: "食う", r: "くう", m: "to eat" },
    ]);
    expect(examplesOutside(info, inBank, new Set(), 1)).toHaveLength(1);
  });
});

test("strokeStart reads the first moveto", () => {
  expect(strokeStart("M52.75,10.5c0.11,0.98")).toEqual({ x: 52.75, y: 10.5 });
  expect(strokeStart("M 31 40 L 2 3")).toEqual({ x: 31, y: 40 });
  expect(strokeStart("c1,2")).toBeNull();
});
