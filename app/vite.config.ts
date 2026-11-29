import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { trimCorpus, type FullSentence } from "../src/sentences-trim";

// sql.js's engine, resolved from this package so the version is the pinned one.
const SQL_WASM = fileURLToPath(new URL("./node_modules/sql.js/dist/sql-wasm.wasm", import.meta.url));

/**
 * Ship sql-wasm.wasm at a FIXED path next to index.html, in dev and in build.
 *
 * The app has no network, so the engine must be inside dist/ (Capacitor copies
 * dist/ into the APK and serves it from https://localhost). A fixed, unhashed
 * name means the platform code is just `locateFile: () => SQL_WASM_URL` with no
 * bundler-specific import, and the dist test can check for the file by name.
 */
function sqlWasm(): Plugin {
  return {
    name: "jlpt-sql-wasm",
    configureServer(server) {
      server.middlewares.use("/sql-wasm.wasm", (_req, res) => {
        res.setHeader("Content-Type", "application/wasm");
        res.end(readFileSync(SQL_WASM));
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "sql-wasm.wasm", source: readFileSync(SQL_WASM) });
    },
  };
}

const DATA = (name: string) => fileURLToPath(new URL(`../data/${name}`, import.meta.url));
const SENTENCES_VIRTUAL = "virtual:sentence-corpus";

/**
 * The sentence corpus, cut at build time (src/sentences-trim.ts says why and
 * how) and shipped as ONE fixed-name file next to index.html, like the wasm.
 *
 * Cut here rather than checked in: data/sentences.json stays the single
 * source, so a corpus rebuild or a blacklist edit reaches the app on the next
 * build with nothing to regenerate by hand. A file rather than a JS import:
 * the app only parses it when the stored copy is out of date, so an ordinary
 * launch pays nothing for it.
 *
 * `virtual:sentence-corpus` gives the bundle the small parts: the hash the
 * import stamp compares against, the blacklist and the bank identity.
 */
function sentenceCorpus(): Plugin {
  let built: { json: string; module: string } | null = null;
  const build = () => {
    if (built) return built;
    const full = JSON.parse(readFileSync(DATA("sentences.json"), "utf8")) as FullSentence[];
    const json = JSON.stringify(trimCorpus(full));
    const blacklist = readFileSync(DATA("sentence-blacklist.txt"), "utf8");
    const bank = readFileSync(DATA("sentences-bank.json"), "utf8");
    const hash = createHash("sha256").update(json).update("\0").update(blacklist).update("\0").update(bank)
      .digest("hex");
    const { items, fingerprint } = JSON.parse(bank) as { items: number; fingerprint: string };
    const module = `export const SENTENCES_HASH = ${JSON.stringify(hash)};
export const SENTENCE_BLACKLIST = ${JSON.stringify(blacklist)};
export const SENTENCE_BANK = ${JSON.stringify({ items, fingerprint })};`;
    return (built = { json, module });
  };
  return {
    name: "jlpt-sentences",
    resolveId(id) { return id === SENTENCES_VIRTUAL ? "\0" + SENTENCES_VIRTUAL : null; },
    load(id) { return id === "\0" + SENTENCES_VIRTUAL ? build().module : null; },
    configureServer(server) {
      server.middlewares.use("/sentences.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(build().json);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "sentences.json", source: build().json });
    },
  };
}

export default defineConfig({
  // Relative asset URLs: the WebView loads index.html from the app bundle, not
  // from a server root, so absolute "/assets/..." paths would not resolve.
  base: "./",
  plugins: [sqlWasm(), sentenceCorpus()],
  // sql.js ships only a CommonJS/UMD build. Excluding it from pre-bundling makes
  // `vite dev` serve it raw ("does not provide an export named 'default'"), so it
  // must be pre-bundled; the wasm is located via locateFile, not the bundler.
  optimizeDeps: { include: ["sql.js"] },
  // The core logic lives in ../src and the word lists in ../data; both are
  // imported directly (data as `?raw`), never copied, so CLI and app share one source.
  server: { fs: { allow: [".."] } },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Android System WebView is evergreen on minSdk 23+ devices with Play updates.
    target: "es2022",
    // The kanji and stroke-order tables are ~640 KB chunks each, loaded with
    // import() after startup (ui/kanji-panel.ts). Their size is the data, not
    // a missed split, so the warning would only be noise.
    chunkSizeWarningLimit: 700,
  },
});
