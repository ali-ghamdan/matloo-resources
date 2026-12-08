import { expect, test } from "bun:test";
import {
  buildPageWordsJson,
  segmentFragmentSubpathsIntoWords,
  type SegmentableSubpath,
} from "./riwayatWordSegmentation";

interface TestSub extends SegmentableSubpath {
  readonly id: string;
}

function sub(id: string, minX: number, minY: number, maxX: number, maxY: number): TestSub {
  return {
    id,
    bbox: { minX, minY, maxX, maxY },
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

function ids(bucket: readonly TestSub[]): string[] {
  return bucket.map((s) => s.id);
}

test("segmentFragmentSubpathsIntoWords groups RTL base glyphs and attaches their diacritics", () => {
  const subs = [
    sub("left-base", 20, 100, 40, 120),
    sub("right-mark", 108, 94, 110, 96),
    sub("middle-base", 60, 100, 80, 120),
    sub("left-mark", 28, 94, 30, 96),
    sub("right-base", 100, 100, 120, 120),
    sub("middle-mark", 68, 94, 70, 96),
  ];

  const words = segmentFragmentSubpathsIntoWords(subs, 3);

  expect(words.map(ids)).toEqual([
    ["right-base", "right-mark"],
    ["middle-base", "middle-mark"],
    ["left-base", "left-mark"],
  ]);
});

test("segmentFragmentSubpathsIntoWords keeps a single-word ayah as one group", () => {
  const subs = [sub("right", 60, 100, 80, 120), sub("left", 20, 100, 40, 120), sub("mark", 38, 94, 40, 96)];

  const words = segmentFragmentSubpathsIntoWords(subs, 1);

  expect(words.length).toBe(1);
  expect(new Set(ids(words[0]!))).toEqual(new Set(["right", "left", "mark"]));
});

test("segmentFragmentSubpathsIntoWords degrades gracefully when clusters are fewer than words", () => {
  const subs = [sub("base", 100, 100, 120, 120), sub("mark", 108, 94, 110, 96)];

  const words = segmentFragmentSubpathsIntoWords(subs, 3);

  expect(words.length).toBe(1);
  expect(ids(words[0]!)).toEqual(["base", "mark"]);
});

test("segmentFragmentSubpathsIntoWords partitions overlapping clusters into non-empty buckets", () => {
  const subs = [sub("right", 5, 100, 15, 120), sub("left", 0, 100, 10, 120)];

  const words = segmentFragmentSubpathsIntoWords(subs, 2);

  expect(words.length).toBe(2);
  expect(words.every((bucket) => bucket.length > 0)).toBe(true);
  expect(words.flatMap(ids).sort()).toEqual(["left", "right"]);
});

test("buildPageWordsJson numbers entries in reading order and ignores duplicate keys", () => {
  const entry = { rasm_uthmani: "بِسْمِ", rasm_imlai: "بسم", qpc: "بِسْمِ", rasm: "بسم", search: "بسم" };

  const json = buildPageWordsJson([
    { key: "1:1:1", ...entry },
    { key: "1:1:2", ...entry, rasm_uthmani: "ٱللَّهِ" },
    { key: "1:1:1", ...entry },
  ]);

  expect(Object.keys(json)).toEqual(["1:1:1", "1:1:2"]);
  expect(json["1:1:1"]?.w).toBe(1);
  expect(json["1:1:2"]?.w).toBe(2);
  expect(json["1:1:2"]?.rasm_uthmani).toBe("ٱللَّهِ");
});
