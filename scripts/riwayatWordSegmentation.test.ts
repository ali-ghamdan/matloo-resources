import { expect, test } from "bun:test";
import {
  buildPageWordsJson,
  groupSubpathsIntoGlyphClusters,
  isBaseGlyph,
  mergeContainedSubpaths,
  mergeOverSplitClusters,
  partitionLettersAcrossComponents,
  segmentFragmentSubpathsIntoWords,
  splitJoinedSubpathByFontMetrics,
  splitPathDataIntoSubpaths,
  type SegmentableSubpath,
  type SplittableSubpath,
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

test("mergeOverSplitClusters merges the horizontally closest adjacent pair down to baseCount", () => {
  const subs = [
    sub("right", 100, 100, 120, 120),
    sub("middle-a", 70, 100, 90, 120),
    sub("middle-b", 62, 100, 68, 120),
    sub("left", 10, 100, 30, 120),
  ];
  const clusters = groupSubpathsIntoGlyphClusters(subs);
  expect(clusters.length).toBe(4);
  const merged = mergeOverSplitClusters(clusters, 3);
  expect(merged.length).toBe(3);
  expect(merged.map((c) => ids(c.subs))).toEqual([
    ["right"],
    ["middle-a", "middle-b"],
    ["left"],
  ]);
});

test("mergeOverSplitClusters merges inner contours into their container first", () => {
  const subs = [
    sub("outer", 60, 100, 100, 130),
    sub("hole", 72, 108, 88, 122),
    sub("other", 10, 100, 30, 130),
  ];
  const clusters = groupSubpathsIntoGlyphClusters(subs);
  expect(clusters.length).toBe(3);
  const merged = mergeOverSplitClusters(clusters, 2);
  expect(merged.map((c) => [...ids(c.subs)].sort())).toEqual([
    ["hole", "outer"],
    ["other"],
  ]);
});

test("splitPathDataIntoSubpaths splits joined path data at each moveto", () => {
  expect(splitPathDataIntoSubpaths("M0 0L10 0ZM20 0L30 0Z")).toEqual(["M0 0L10 0Z", "M20 0L30 0Z"]);
  expect(splitPathDataIntoSubpaths("M0 0L10 0Z")).toEqual(["M0 0L10 0Z"]);
});

test("splitJoinedSubpathByFontMetrics cuts a joined stroke at font-guided X boundaries", () => {
  const joined: SplittableSubpath = {
    d: "M0 100L100 100L100 120L0 120Z",
    bbox: { minX: 0, minY: 100, maxX: 100, maxY: 120 },
    cx: 50,
    cy: 110,
  };
  // First letter (rightmost) gets 3/4 of the advance, second gets 1/4.
  const pieces = splitJoinedSubpathByFontMetrics(joined, 2, [3, 1]);
  expect(pieces.length).toBe(2);
  expect(pieces[0]!.bbox).toEqual({ minX: 25, minY: 100, maxX: 100, maxY: 120 });
  expect(pieces[1]!.bbox).toEqual({ minX: 0, minY: 100, maxX: 25, maxY: 120 });
  expect(pieces[0]!.d).toContain("Z");
});

test("splitJoinedSubpathByFontMetrics keeps single-letter subpaths intact", () => {
  const single: SplittableSubpath = {
    d: "M0 100L20 100L20 112L0 112Z",
    bbox: { minX: 0, minY: 100, maxX: 20, maxY: 112 },
    cx: 10,
    cy: 106,
  };
  expect(splitJoinedSubpathByFontMetrics(single, 1, [1])).toEqual([single]);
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

test("isBaseGlyph classifies wide horizontal diacritics as marks", () => {
  expect(isBaseGlyph(sub("fathah", 100, 95, 108, 97))).toBe(false);
  expect(isBaseGlyph(sub("alif", 100, 100, 102, 112))).toBe(true);
});

test("mergeContainedSubpaths attaches inner counter holes to their enclosing outer contour", () => {
  const outer: SplittableSubpath = {
    d: "M60 100L100 100L100 130L60 130Z",
    bbox: { minX: 60, minY: 100, maxX: 100, maxY: 130 },
    cx: 80,
    cy: 115,
  };
  const hole: SplittableSubpath = {
    d: "M72 108L88 108L88 122L72 122Z",
    bbox: { minX: 72, minY: 108, maxX: 88, maxY: 122 },
    cx: 80,
    cy: 115,
  };
  const merged = mergeContainedSubpaths([outer, hole]);
  expect(merged.length).toBe(1);
  expect(merged[0]!.d).toBe(`${outer.d}${hole.d}`);
});

test("partitionLettersAcrossComponents distributes letters by component width vs font advances", () => {
  expect(partitionLettersAcrossComponents([60, 20], [10, 10, 10, 10])).toEqual([3, 1]);
  expect(partitionLettersAcrossComponents([20, 40], [10, 10, 10])).toEqual([1, 2]);
});
