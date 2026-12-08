import { expect, test } from "bun:test";
import { preprocessQuranSvg, preprocessQuranSvgWithWords } from "./quranwsRiwayatMushafs";

test("preprocessQuranSvg does not assign header diacritics within 14 units to adjacent ayah", () => {
  // Ayah 78:40 occupies y=180..249; a Surah header diacritic sits at y=258 (dy=9 > 4).
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550">`,
    `<path class="ayahPolygon" surah="78" ayah="40" d="M 10 180 L 330 180 L 330 249 L 10 249 Z"/>`,
    `<g id="ayah_markers"></g>`,
    `<g id="content">`,
    `<path d="M 100 200 L 140 200 L 140 220 L 100 220 Z"/>`,
    `<path d="M 165 256 L 175 256 L 175 260 L 165 260 Z"/>`,
    `</g>`,
    `</svg>`,
  ].join("");

  const out = preprocessQuranSvg(svg, 583);
  expect(out).toContain(`data-ayah-key="78:40"`);
  expect(out).toContain(`data-kind="ornament"`);
  expect(out).not.toMatch(/data-ayah-key="78:40"[^>]*>.*?165 256/);
});

test("preprocessQuranSvg matches bottom-to-top ayah-marks to each ayah's last ring", () => {
  // 75:38 spans line 1 (x=0..160, y=250..288) and line 2 right (x=260..340, y=288..320),
  // so its union bbox covers line 2 left (x=0..260, y=288..320) where 75:39 ends.
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550">`,
    `<path class="ayahPolygon" surah="75" ayah="38" d="M 0 250 L 160 250 L 160 288 L 0 288 Z M 260 288 L 340 288 L 340 320 L 260 320 Z"/>`,
    `<path class="ayahPolygon" surah="75" ayah="39" d="M 0 288 L 260 288 L 260 320 L 0 320 Z"/>`,
    `<g id="ayah_markers">`,
    `<g class="ayah-mark"><g transform="translate(15 304)"><path d="M 0 0 L 4 0 L 4 4 Z"/></g></g>`,
    `<g class="ayah-mark"><g transform="translate(275 304)"><path d="M 0 0 L 4 0 L 4 4 Z"/></g></g>`,
    `</g>`,
    `<g id="content">`,
    `<path d="M 280 295 L 320 295 L 320 310 L 280 310 Z"/>`,
    `<path d="M 50 295 L 200 295 L 200 310 L 50 310 Z"/>`,
    `</g>`,
    `</svg>`,
  ].join("");

  const out = preprocessQuranSvg(svg, 578);
  expect(out).toContain(`id="mark-75-38" data-ayah-key="75:38"`);
  expect(out).toContain(`id="mark-75-39" data-ayah-key="75:39"`);
  expect(out).toContain(`<g id="mark-75-39" data-ayah-key="75:39" class="ayah-mark"><g transform="translate(15 304)">`);
  expect(out).toContain(`<g id="mark-75-38" data-ayah-key="75:38" class="ayah-mark"><g transform="translate(275 304)">`);
});

test("preprocessQuranSvg emits per-surah surah-name and basmalah groups", () => {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550">`,
    `<path class="ayahPolygon" surah="78" ayah="40" d="M 10 180 L 330 180 L 330 249 L 10 249 Z"/>`,
    `<path class="ayahPolygon" surah="79" ayah="1" d="M 220 332 L 330 332 L 330 363 L 220 363 Z"/>`,
    `<g id="ayah_markers"></g>`,
    `<g id="content">`,
    `<path d="M 100 200 L 140 200 L 140 220 L 100 220 Z"/>`,
    `<path d="M 120 260 L 220 260 L 220 285 L 120 285 Z"/>`,
    `<path d="M 100 302 L 240 302 L 240 322 L 100 322 Z"/>`,
    `<path d="M 240 340 L 300 340 L 300 355 L 240 355 Z"/>`,
    `</g>`,
    `</svg>`,
  ].join("");

  const out = preprocessQuranSvg(svg, 583);
  expect(out).toContain(`<g class="surah-name" data-sid="79"><path data-kind="header-ink"`);
  expect(out).toContain(`<g class="basmalah" data-sid="79"><path data-kind="body"`);
});

test("preprocessQuranSvgWithWords emits one word group per segmented word and a matching sidecar", () => {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 345 550">`,
    `<path class="ayahPolygon" surah="1" ayah="1" d="M 10 180 L 330 180 L 330 249 L 10 249 Z"/>`,
    `<g id="ayah_markers"></g>`,
    `<g id="content">`,
    `<path d="M 100 200 L 140 200 L 140 220 L 100 220 Z"/>`,
    `<path d="M 200 200 L 240 200 L 240 220 L 200 220 Z"/>`,
    `</g>`,
    `</svg>`,
  ].join("");

  const { svg: out, wordsJson } = preprocessQuranSvgWithWords(
    svg,
    1,
    new Map([
      ["1:1", [
        { rasm_uthmani: "بِسْمِ", rasm_imlai: "بسم", qpc: "بِسْمِ", rasm: "بسم", search: "بسم", w: 1 },
        { rasm_uthmani: "ٱللَّهِ", rasm_imlai: "الله", qpc: "ٱللَّهِ", rasm: "ٱلله", search: "الله", w: 2 },
      ]],
    ]),
  );

  expect(out).toContain(`data-word-key="1:1:1"`);
  expect(out).toContain(`data-word-key="1:1:2"`);
  expect(out).toMatch(/data-word-key="1:1:1"><path[^>]*d="M200 200/);
  expect(out).toMatch(/data-word-key="1:1:2"><path[^>]*d="M100 200/);
  expect(Object.keys(wordsJson)).toEqual(["1:1:1", "1:1:2"]);
  expect(wordsJson["1:1:1"]?.w).toBe(1);
  expect(wordsJson["1:1:2"]?.w).toBe(2);
});

