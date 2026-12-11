import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QvpEngine, Sel } from "@quran.ws/engine";
import { preprocessQuranSvgWithWords } from "./quranwsRiwayatMushafs";
import { buildLettersSvg, buildWordsIndexJson } from "./riwayatLetterLayer";

function pageSvg(): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550" data-page="1">`,
    `<path class="ayahPolygon" surah="1" ayah="1" d="M 10 180 L 330 180 L 330 249 L 10 249 Z"/>`,
    `<g id="ayah_markers"></g>`,
    `<g id="content">`,
    `<path d="M 100 200 L 140 200 L 140 220 L 100 220 Z"/>`,
    `<path d="M 108 186 L 112 186 L 112 190 L 108 190 Z"/>`,
    `<path d="M 200 200 L 240 200 L 240 220 L 200 220 Z"/>`,
    `<path d="M 208 186 L 212 186 L 212 190 L 208 190 Z"/>`,
    `</g>`,
    `</svg>`,
  ].join("");
}

function entry(qpc: string) {
  return {
    rasm_uthmani: qpc,
    rasm_imlai: qpc.replace(/[\u064B-\u065F]/g, ""),
    qpc,
    rasm: qpc.replace(/[\u064B-\u065F]/g, ""),
    search: qpc.replace(/[\u064B-\u065F]/g, ""),
    w: 1,
  };
}

function wasmBytes(): Uint8Array {
  return new Uint8Array(
    readFileSync(join(import.meta.dir, "..", "node_modules", "@quran.ws", "engine", "web", "qvp_ffi.wasm")),
  );
}

test("buildLettersSvg groups subpaths into letters in spelling order", () => {
  const { svg: segmented } = preprocessQuranSvgWithWords(
    pageSvg(),
    1,
    new Map([["1:1", [{ ...entry("بِسْمِ"), w: 1 }, { ...entry("ٱللَّهِ"), w: 2 }]]]),
  );
  const letters = buildLettersSvg(segmented, new Map([["1:1:1", "بِسْمِ"], ["1:1:2", "ٱللَّهِ"]]));
  expect(letters).toContain(`data-word-key="1:1:1"`);
  expect(letters).toContain(`<g class="letter" data-text="ب" data-index="0" data-at="0">`);
  expect(letters).toContain(`M208 186`);
  expect(segmented).toContain(`data-word-key="1:1:1"`);
});

test("buildLettersSvg splits a joined stroke into one cut piece per base letter", () => {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550" data-page="1">`,
    `<g class="line" data-line="1"><g class="ayah-fragment" data-ayah-key="1:1" data-fragment="1" data-ayah-fragments="1">`,
    `<g class="word" data-word-key="1:1:1"><path data-kind="body" fill-rule="evenodd" d="M100 200L220 200L220 220L100 220Z"/></g>`,
    `</g></g></svg>`,
  ].join("");
  const letters = buildLettersSvg(svg, new Map([["1:1:1", "بَسْمِ"]]));
  expect(letters).toContain(`data-text="ب" data-index="0" data-at="0"`);
  expect(letters).toContain(`data-text="س" data-index="1" data-at="2"`);
  expect(letters).toContain(`data-text="م" data-index="2" data-at="4"`);
  expect(letters.match(/data-cut="1"/g)?.length).toBeGreaterThanOrEqual(3);
  expect(letters).not.toContain("data-unsplit");
});

test("buildLettersSvg keeps wide diacritics and single-letter strokes intact without sub-splits", () => {
  const markD = "M138 190L166 190L166 192L138 192Z";
  const singleLetterD = "M180 200L195 200L195 220L180 220Z";
  const joinedTwoLettersD = "M100 200L160 200L160 220L100 220Z";
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550" data-page="1">`,
    `<g class="line" data-line="1"><g class="ayah-fragment" data-ayah-key="1:1" data-fragment="1" data-ayah-fragments="1">`,
    `<g class="word" data-word-key="1:1:1"><path data-kind="body" fill-rule="evenodd" d="${singleLetterD}${joinedTwoLettersD}${markD}"/></g>`,
    `</g></g></svg>`,
  ].join("");
  const letters = buildLettersSvg(svg, new Map([["1:1:1", "وَمَا"]]));
  // Single-letter stroke and wide diacritic must each appear intact once, never sliced.
  expect(letters).toContain(singleLetterD);
  expect(letters).toContain(markD);
  expect(letters.split(markD).length - 1).toBe(1);
  expect(letters.match(/<g class="letter"/g)?.length).toBe(3);
});

test("buildLettersSvg still emits cut pieces when all word subpaths are shorter than BASE_GLYPH_MIN_HEIGHT", () => {
  const shortA = "M120 200L130 200L130 202.5L120 202.5Z";
  const shortB = "M100 200L110 200L110 202.5L100 202.5Z";
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550" data-page="1">`,
    `<g class="line" data-line="1"><g class="ayah-fragment" data-ayah-key="1:1" data-fragment="1" data-ayah-fragments="1">`,
    `<g class="word" data-word-key="1:1:1"><path data-kind="body" fill-rule="evenodd" d="${shortA}${shortB}"/></g>`,
    `</g></g></svg>`,
  ].join("");
  const letters = buildLettersSvg(svg, new Map([["1:1:1", "بِ"]]));
  expect(letters).toContain(`data-cut="1"`);
  expect(letters.match(/<g class="letter"/g)?.length).toBe(1);
});

test("engine attaches words and letters and styles Sel.wordChars", async () => {
  const qvpConvert = Bun.which("qvp-convert");
  expect(qvpConvert).not.toBeNull();

  const root = mkdtempSync(join(tmpdir(), "riwayat-letter-layer-"));
  const lettersSvgDir = join(root, "letters-svg");
  const wordsSvgDir = join(root, "words-svg");
  const outDir = join(root, "out");
  const wordsIndexDir = join(root, "words-index");
  const lettersIndexDir = join(root, "letters-index");
  for (const dir of [lettersSvgDir, wordsSvgDir, outDir, wordsIndexDir, lettersIndexDir]) {
    Bun.spawnSync(["mkdir", "-p", dir]);
  }

  const { svg: segmented, wordsJson } = preprocessQuranSvgWithWords(
    pageSvg(),
    1,
    new Map([["1:1", [{ ...entry("بِسْمِ"), w: 1 }, { ...entry("ٱللَّهِ"), w: 2 }]]]),
  );
  const letters = buildLettersSvg(
    segmented,
    new Map(Object.entries(wordsJson).map(([key, value]) => [key, value.qpc])),
  );

  const wordsSvg = join(wordsSvgDir, "001.svg");
  const lettersSvg = join(lettersSvgDir, "001.svg");
  const qvp = join(root, "001.qvp");
  writeFileSync(wordsSvg, segmented, "utf-8");
  writeFileSync(lettersSvg, letters, "utf-8");
  writeFileSync(join(wordsIndexDir, "001.json"), buildWordsIndexJson(wordsJson), "utf-8");
  writeFileSync(join(lettersIndexDir, "001.json"), buildWordsIndexJson(wordsJson), "utf-8");

  const converted = Bun.spawnSync([qvpConvert!, "svg2qvp", wordsSvg, qvp]);
  expect(converted.exitCode).toBe(0);

  const lettersRun = Bun.spawnSync([
    qvpConvert!,
    "letters",
    lettersSvgDir,
    wordsSvgDir,
    outDir,
    wordsIndexDir,
    lettersIndexDir,
  ]);
  expect(lettersRun.exitCode).toBe(0);
  const qvlBytes = new Uint8Array(readFileSync(join(outDir, "001.qvl")));
  expect(qvlBytes.subarray(0, 4)).toEqual(new Uint8Array([81, 86, 76, 49]));

  const engine = await QvpEngine.init(wasmBytes());
  try {
    const page = engine.loadPage(new Uint8Array(readFileSync(qvp)));
    const updated = page.attachWords(wordsJson);
    expect(updated).toBeGreaterThan(0);
    expect(page.attachLetters(qvlBytes)).toBe(true);
    expect(page.hasLetters()).toBe(true);
    expect(page.style(Sel.wordChars(0, 0, 1), "#FF7E1E")).toBeGreaterThanOrEqual(0);
    page.free();
  } finally {
    engine.free();
  }
});
