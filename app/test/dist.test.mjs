// Checks the BUILT app (run `npm run build` first), because the risks are in
// what Vite emits, not in the source: the wasm must be in dist/ (no network on
// device), and no Bun/Node module may have been pulled into the bundle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const built = existsSync(join(dist, "index.html"));
const skip = built ? false : "dist/ not built; run npm run build";

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test("sql-wasm.wasm ships at the fixed path and is a valid module", { skip }, async () => {
  const bytes = readFileSync(join(dist, "sql-wasm.wasm"));
  await WebAssembly.compile(bytes);
});

test("no bun: or node: imports leaked into the bundle", { skip }, () => {
  for (const f of files(dist).filter((f) => f.endsWith(".js"))) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /["'](bun|node):[a-z]/, f);
  }
});

test("asset URLs are relative, so the WebView resolves them from the bundle", { skip }, () => {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  assert.doesNotMatch(html, /(src|href)="\/(?!\/)/);
});

test("sentences.json ships at the fixed path: the trimmed cut, not the full corpus, and not in the JS", { skip }, () => {
  const bytes = statSync(join(dist, "sentences.json")).size;
  const cut = JSON.parse(readFileSync(join(dist, "sentences.json"), "utf8"));
  const full = JSON.parse(readFileSync(fileURLToPath(new URL("../../data/sentences.json", import.meta.url)), "utf8"));
  assert.ok(cut.length > 1000 && cut.length < full.length / 3, `${cut.length} of ${full.length}`);
  // The size budget behind the cut (app/README.md): ~1.4 MB in the APK, ~3 MB in study.db.
  assert.ok(bytes < 2_000_000, `${bytes} bytes`);
  const byId = new Map(full.map((s) => [s.id, s]));
  for (const s of cut.slice(0, 200)) {
    const { enId: _e, ...orig } = byId.get(s.id);
    assert.deepEqual(s, orig, `sentence ${s.id} copied unchanged`);
  }
  // Parsed only when an import is due, so it must not also sit in the bundle.
  for (const f of files(dist).filter((f) => f.endsWith(".js"))) {
    assert.ok(!readFileSync(f, "utf8").includes(cut[0].ja), f);
  }
});

test("kanji and stroke data stay out of the startup chunk", { skip }, () => {
  // The entry chunk is what index.html loads; the ~1.3 MB of kanji data must
  // be in import()ed chunks of its own, or every launch parses it.
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const entry = html.match(/src="\.\/(assets\/index-[^"]+\.js)"/)?.[1];
  assert.ok(entry, "entry chunk in index.html");
  const src = readFileSync(join(dist, entry), "utf8");
  // 食's first KanjiVG stroke, and a kanji.json example gloss.
  assert.doesNotMatch(src, /M52\.75,10\.5c0\.11,0\.98/);
  assert.doesNotMatch(src, /eating until one is full/);
  const assets = readdirSync(join(dist, "assets"));
  assert.ok(assets.some((n) => /^kanji-data-.*\.js$/.test(n)), "kanji-data chunk");
  assert.ok(assets.some((n) => /^strokes-data-.*\.js$/.test(n)), "strokes-data chunk");
});
