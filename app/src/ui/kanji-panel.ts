/**
 * Word details under a revealed word: a kanji panel (meaning, readings,
 * strokes, radical, a stroke-order animation, other bank words with the same
 * kanji) and "don't mix up" hints (bank words with the same or a near sound,
 * or a look-alike kanji). Display only; none of it changes what is asked or
 * graded, and like the memory hint it is shown only once the word is
 * revealed, never while a question is open.
 *
 * The data is ~1.3 MB of JSON, so it lives in two lazily imported chunks
 * (kanji-data.ts, strokes-data.ts). The blocks are drawn at once with what is
 * known without it (the word's kanji) and filled in when the chunk arrives;
 * after the first time it is cached and they are filled synchronously.
 */
import {
  confusionsFor, examplesOutside, familyFor, kanjiOf, readingsFor, splitKun, strokeStart, wordKey,
  type KanjiIndex, type KanjiInfo, type RelatedIndex,
} from "../../../src/kanji";
import { getSetting } from "../../../src/schema";
import type { Db } from "../../../src/sqlite";
import { h, parseReveal } from "./dom";
import { reducedMotion } from "./fx";

/** settings keys (app-only, so `app_` prefixed like extras.ts). */
export const APP_KANJI_KEY = "app_show_kanji";
export const APP_CONFUSE_KEY = "app_show_confusions";

/** When the details are drawn. There is no "asking": a question never shows them. */
export type DetailsMoment = "teach" | "wrong" | "right";

// ------------------------------------------------------------ lazy data

type WordData = { kanji: KanjiIndex; related: RelatedIndex };
let wordData: WordData | null = null;
let wordLoad: Promise<WordData> | null = null;
let strokeData: Readonly<Record<string, string[]>> | null = null;
let strokeLoad: Promise<Readonly<Record<string, string[]>>> | null = null;

function loadWords(): Promise<WordData> {
  return wordLoad ??= import("./kanji-data").then((m) => (wordData = { kanji: m.kanji, related: m.related }));
}
function loadStrokes(): Promise<Readonly<Record<string, string[]>>> {
  return strokeLoad ??= import("./strokes-data").then((m) => (strokeData = m.strokes));
}

/**
 * Fetch both chunks once the app is idle, so the first revealed word does not
 * wait on them. Idle, not at import: the first launch seeds 5,257 cards, and
 * parsing 1.3 MB of JSON in the middle of that would only delay the first card.
 */
export function preloadWordDetails(): void {
  const go = () => { void loadWords().catch(() => {}); void loadStrokes().catch(() => {}); };
  if ("requestIdleCallback" in window) requestIdleCallback(go, { timeout: 4000 });
  else setTimeout(go, 1500);
}

// ------------------------------------------------- what the learner knows

/** Words the learner has been introduced to (any mode), as wordKey()s. */
function knownWords(db: Db): Set<string> {
  return new Set(db.query<{ expression: string; reading: string }, []>(
    `SELECT DISTINCT i.expression, i.reading FROM items i
       JOIN cards c ON c.item_id = i.id WHERE c.introduced = 1`).all()
    .map((r) => wordKey(r.expression, r.reading)));
}

/** Every bank spelling, to tell jisho's example words that are outside it. Fixed per seed, so cached. */
let bankSpellings: { db: Db; set: Set<string> } | null = null;
function inBank(db: Db): (expression: string) => boolean {
  if (bankSpellings?.db !== db) {
    bankSpellings = { db, set: new Set(db.query<{ expression: string }, []>(
      "SELECT DISTINCT expression FROM items").all().map((r) => r.expression)) };
  }
  const set = bankSpellings.set;
  return (e) => set.has(e);
}

// ------------------------------------------------------------ blocks

/**
 * Both blocks for a revealed word, in one container, or null when neither
 * applies (both turned off). `reveal` is the Question.reveal string.
 *
 * Kanji panel: open on the teach card (first kanji's words open too), one tap
 * away after an answer: it is reference, and after a miss the word itself
 * comes first. Don't mix up: open on the teach card and after a miss, when
 * the confusion is the likely cause; one tap away after a right answer.
 */
export function wordDetails(db: Db, reveal: string, moment: DetailsMoment): HTMLElement | null {
  const p = parseReveal(reveal);
  if (!p) return null;
  const showKanji = getSetting(db, APP_KANJI_KEY, "1") === "1";
  const showConfuse = getSetting(db, APP_CONFUSE_KEY, "1") === "1";
  const chars = showKanji ? kanjiOf(p.expression) : [];
  if (!chars.length && !showConfuse) return null;

  const box = h("div", { class: "word-details" });
  // The kanji are known without the data, so the panel's summary (and its
  // place on screen) is there at once; only its rows wait for the chunk.
  const panel = chars.length ? kanjiPanel(chars, moment === "teach") : null;
  if (panel) box.append(panel.el);

  const fill = (d: WordData) => {
    if (panel) panel.fill(db, d, p.expression, p.reading);
    if (showConfuse) {
      const c = confuseBlock(d.related, p.expression, p.reading, moment !== "right");
      if (c) box.append(c);
    }
  };
  if (wordData) fill(wordData);
  else loadWords().then(fill).catch(() => {
    // The chunk is inside the APK, so this is a broken build, not a network
    // blip: say so in the panel rather than leaving it empty.
    panel?.el.append(h("p", { class: "muted small" }, "Kanji details could not be loaded."));
  });
  return box;
}

function kanjiPanel(chars: string[], open: boolean) {
  const body = h("div", { class: "kj-list" });
  const el = h("details", { class: "fold kanji-panel", open },
    h("summary", null, "漢字 Kanji", h("span", { class: "fold-peek", lang: "ja" }, chars.join(" "))), body);
  let rows: Row[] = [];
  let played = false;
  /** Animate the first kanji the first time the panel is seen open. */
  const autoplay = () => {
    if (played || !el.open || !rows[0]) return;
    played = true;
    // Next frame: on the teach card this runs while the card is still being
    // built, and the stroke lengths and the animation want it on screen.
    const first = rows[0];
    requestAnimationFrame(() => first.play());
  };
  el.addEventListener("toggle", autoplay);
  return {
    el,
    fill(db: Db, d: WordData, expression: string, reading: string) {
      const known = knownWords(db);
      const bank = inBank(db);
      rows = chars.map((k, i) => kanjiRow(k, d.kanji[k], familyFor(d.related, expression, reading, k, known),
        d.kanji[k] ? examplesOutside(d.kanji[k], bank, new Set([expression])) : [], i === 0));
      body.replaceChildren(...rows.map((r) => r.el));
      autoplay();
    },
  };
}

interface Row { el: HTMLElement; play(): void }

/**
 * One kanji: the character drawn stroke by stroke (tap to replay), its
 * meaning and readings, and, one tap further, the bank words that share it.
 */
function kanjiRow(k: string, info: KanjiInfo | undefined, family: ReturnType<typeof familyFor>,
  outside: ReturnType<typeof examplesOutside>, open: boolean): Row {
  const draw = strokeBox(k);
  if (!info) {
    return { el: h("div", { class: "kj" }, h("div", { class: "kj-head" }, draw.el)), play: draw.play };
  }
  const { on, kun } = readingsFor(info);
  const head = h("div", { class: "kj-head" }, draw.el,
    h("div", { class: "kj-info" },
      h("p", { class: "kj-meaning" }, info.meaning),
      on.length ? h("p", { class: "kj-read", lang: "ja" }, h("span", { class: "kj-tag" }, "音"), on.join("・")) : null,
      kun.length ? h("p", { class: "kj-read", lang: "ja" }, h("span", { class: "kj-tag" }, "訓"), kunRuns(kun)) : null,
      h("p", { class: "kj-meta" }, `${info.strokes} strokes`,
        info.radical ? [" · ", h("span", { lang: "zh-Hant" }, "部首 "),
          h("span", { class: "jp", lang: "ja" }, info.radical.symbol), ` ${info.radical.meaning}`] : null)));
  if (!family.length && !outside.length) return { el: h("div", { class: "kj" }, head), play: draw.play };

  const words = h("ul", { class: "kf-list" }, family.map((w) => h("li", { class: w.known ? "kf known" : "kf" },
    h("span", { class: "kf-w", lang: "ja" }, mark(w.e, k)),
    w.r !== w.e ? h("span", { class: "kf-r", lang: "ja" }, w.r) : null,
    h("span", { class: "kf-m" }, w.m),
    w.known ? h("span", { class: "kf-k", title: "You have studied this word" }, "✓") : null)));
  const more = outside.length ? [
    h("p", { class: "kf-out" }, "Not in the word list"),
    h("ul", { class: "kf-list out" }, outside.map((w) => h("li", { class: "kf" },
      h("span", { class: "kf-w", lang: "ja" }, mark(w.e, k)),
      h("span", { class: "kf-r", lang: "ja" }, w.r),
      h("span", { class: "kf-m" }, w.m)))),
  ] : null;
  const label = family.length ? `${family.length} word${family.length === 1 ? "" : "s"} with ${k}` : `Words with ${k}`;
  const fam = h("details", { class: "kj-fam", open },
    h("summary", null, label), family.length ? words : null, more);
  return { el: h("div", { class: "kj" }, head, fam), play: draw.play };
}

/** た・べる with the okurigana muted (only た is the kanji); ひと〜 for a prefix use. */
function kunRuns(kun: string[]): (Node | string)[] {
  return kun.flatMap((r, i) => {
    const k = splitKun(r);
    return [i ? "・" : "", k.affix === "suffix" ? "〜" : "", k.stem,
      k.okurigana ? h("span", { class: "okuri" }, k.okurigana) : "", k.affix === "prefix" ? "〜" : ""]
      .filter((x) => x !== "");
  });
}

/** The word with this row's kanji picked out, so the shared part is what the eye lands on. */
function mark(word: string, k: string): (Node | string)[] {
  return word.split(k).flatMap((s, i) => i ? [h("b", { class: "kf-hit" }, k), s] : [s]).filter((x) => x !== "");
}

// --------------------------------------------------------- stroke order

const SVG = "http://www.w3.org/2000/svg";
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/**
 * The kanji drawn from its KanjiVG strokes, in order. Each stroke's dash is
 * normalised with pathLength=1, so dashoffset 1 -> 0 draws it whatever its
 * length; the duration still follows the real length so a long sweep is not
 * rushed and a dot does not linger. A faint copy underneath shows where the
 * strokes are going. With reduced motion there is no animation: the finished
 * character with each stroke numbered at its start carries the same order.
 *
 * Until strokes-data arrives it is the character in the Japanese font, so the
 * row is never blank.
 */
function strokeBox(k: string): Row {
  const btn = h("button", { class: "kj-draw", type: "button", lang: "ja", "aria-label": `Stroke order of ${k}: replay` },
    h("span", { class: "kj-glyph" }, k));
  let paths: SVGPathElement[] = [];
  let want = false;

  const build = (ds: string[]) => {
    const still = reducedMotion();
    const root = svg("svg", { viewBox: "0 0 109 109", "aria-hidden": "true", class: still ? "kj-svg still" : "kj-svg" });
    root.append(svg("path", { class: "kj-grid", d: "M54.5 0V109M0 54.5H109" }));
    const ghost = svg("g", { class: "kj-ghost" });
    const ink = svg("g", { class: "kj-ink" });
    for (const d of ds) {
      ghost.append(svg("path", { d }));
      ink.append(svg("path", { d, pathLength: 1 }));
    }
    root.append(ghost, ink);
    if (still) {
      const nums = svg("g", { class: "kj-num" });
      ds.forEach((d, i) => {
        const s = strokeStart(d);
        if (!s) return;
        // Just above-left of where the brush lands, kept inside the box.
        const t = svg("text", { x: Math.min(100, Math.max(2, s.x - 9)), y: Math.min(107, Math.max(11, s.y + 2)) });
        t.textContent = String(i + 1);
        nums.append(t);
      });
      root.append(nums);
    }
    paths = [...ink.querySelectorAll("path")];
    btn.replaceChildren(root);
    if (want) play();
  };

  function play(): void {
    want = true;
    if (!strokeData) { loadStrokes().then((s) => { if (!paths.length && s[k]) build(s[k]); }).catch(() => {}); return; }
    if (!paths.length || reducedMotion()) return;
    const accent = getComputedStyle(btn).getPropertyValue("--accent").trim() || "currentColor";
    for (const a of btn.getAnimations({ subtree: true })) a.cancel();
    let at = 0;
    for (const p of paths) {
      const len = p.getTotalLength();
      const ms = Math.min(700, Math.max(180, len * 7));
      // fill "backwards": hidden through its delay, then back to the CSS
      // (drawn, ink colour) once done. The stroke in progress is in the accent.
      // From 1.05, not 1: the CSS dash pattern is "1 2", and a dash ending
      // exactly at the path's start still paints its round cap as a dot.
      p.animate([{ strokeDashoffset: 1.05, stroke: accent }, { strokeDashoffset: 0, stroke: accent }],
        { duration: ms, delay: at, easing: "cubic-bezier(0.4, 0, 0.6, 1)", fill: "backwards" });
      at += ms + 90;
    }
  }

  btn.addEventListener("click", (e) => { e.preventDefault(); play(); });
  if (strokeData?.[k]) build(strokeData[k]);
  else loadStrokes().then((s) => { if (s[k]) build(s[k]); }).catch(() => { /* the glyph stays */ });
  return { el: btn, play };
}

// --------------------------------------------------------- don't mix up

function confuseBlock(related: RelatedIndex, expression: string, reading: string, open: boolean): HTMLElement | null {
  const list = confusionsFor(related, expression, reading);
  if (!list.length) return null;
  return h("details", { class: "fold confuse", open },
    h("summary", null, h("span", { lang: "zh-Hant" }, "易混淆"), " Don't mix up"),
    h("ul", { class: "cf-list" }, list.map((c) => h("li", { class: "cf" },
      h("span", { class: "cf-w", lang: "ja" }, c.e),
      c.r !== c.e ? h("span", { class: "cf-r", lang: "ja" }, c.r) : null,
      h("span", { class: "cf-m" }, c.m),
      h("span", { class: `cf-why why-${c.label.kind}` },
        h("span", { lang: "zh-Hant" }, c.label.zh), " ", c.label.en),
      c.tip ? h("span", { class: "cf-tip", lang: "zh-HK" }, c.tip) : null))));
}
