import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bankEntries } from "./bank";
import { originFor, parseOrigins, ORIGIN_LABEL } from "./origins";

const read = (f: string) => readFileSync(new URL("../data/" + f, import.meta.url), "utf8");

describe("origins", () => {
  const tsv = read("origins.tsv");
  const index = parseOrigins(tsv);

  test("parses every data row", () => {
    const rows = tsv.split("\n").slice(1).filter(Boolean);
    expect(index.size).toBe(rows.length);
    expect(index.size).toBeGreaterThan(100);
  });

  test("every row names a word in the bank", () => {
    const bank = new Set(bankEntries({ n5: read("n5.csv"), n4: read("n4.csv"), wordCorrections: read("word-corrections.csv") })
      .map((e) => `${e.expression}\t${e.reading}`));
    const missing = [...index.keys()].filter((k) => !bank.has(k));
    expect(missing).toEqual([]);
  });

  test("notes stay short enough for a phone card", () => {
    const long = [...index.entries()].filter(([, o]) => [...o.note].length > 50).map(([k]) => k);
    expect(long).toEqual([]);
  });

  test("lookups and labels", () => {
    expect(originFor(index, "手紙", "てがみ")?.kind).toBe("false");
    expect(originFor(index, "今日", "きょう")?.kind).toBe("jukujikun");
    expect(originFor(index, "パン", "パン")?.note).toContain("pão");
    expect(originFor(index, "山", "やま")).toBeUndefined();
    for (const o of index.values()) expect(ORIGIN_LABEL[o.kind]).toBeTruthy();
  });

  test("ignores the header and malformed rows", () => {
    const i = parseOrigins("expression\treading\tkind\tnote\nA\ta\tbogus\tx\nB\tb\tclip\t\nC\tc\tclip\tok\n");
    expect([...i.keys()]).toEqual(["C\tc"]);
  });
});
