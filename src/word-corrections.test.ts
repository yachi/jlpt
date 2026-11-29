import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { openDb } from "./db";
import { bankFingerprint, seedFrom } from "./bank";

describe("data/word-corrections.csv", () => {
  const files = () => {
    const read = (n: string) => readFileSync(new URL(`../data/${n}`, import.meta.url), "utf8");
    return { n5: read("n5.csv"), n4: read("n4.csv"), glossCorrections: read("gloss-corrections.csv"),
      falseFriends: read("false-friends.txt"), wordCorrections: read("word-corrections.csv") };
  };

  test("an old database is renamed in place: same ids, progress kept, fingerprint of a fresh seed", () => {
    const f = files();
    const old = openDb(":memory:");
    seedFrom(old, { ...f, wordCorrections: null });
    const before = old.query<{ id: number }, []>("SELECT id FROM items WHERE expression = '楽む'").get()!;
    old.query("UPDATE cards SET introduced = 1 WHERE item_id = ?").run(before.id);
    seedFrom(old, f);
    const after = old.query<{ id: number; expression: string }, [number]>("SELECT id, expression FROM items WHERE id = ?").get(before.id)!;
    expect(after.expression).toBe("楽しむ");
    expect(old.query("SELECT 1 FROM items WHERE expression = '楽む'").get()).toBeNull();
    expect(old.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM cards WHERE item_id = ? AND introduced = 1").get(before.id)!.n).toBeGreaterThan(0);

    const fresh = openDb(":memory:");
    seedFrom(fresh, f);
    expect(bankFingerprint(old)).toBe(bankFingerprint(fresh));
  });

  test("words upstream left without a reading are seeded after every CSV row", () => {
    const fresh = openDb(":memory:");
    seedFrom(fresh, files());
    const late = fresh.query<{ expression: string }, []>("SELECT expression FROM items ORDER BY id DESC LIMIT 2").all().map((r) => r.expression);
    expect(late.sort()).toEqual(["かまう", "ご覧になる"].sort());
    for (const [e, r] of [["頂く", "いただく"], ["真ん中", "まんなか"], ["楽しむ", "たのしむ"]] as const)
      expect(fresh.query("SELECT 1 FROM items WHERE expression = ? AND reading = ?").get(e, r)).not.toBeNull();
  });
});
