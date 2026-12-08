import { fold, type Mushaf } from "@quran.ws/text";

/**
 * One entry of a Matloo word sidecar (`words/NNN.words.json`), keyed
 * `surah:ayah:word` in the enclosing record.
 */
export interface PageWordEntry {
  readonly rasm_uthmani: string;
  readonly rasm_imlai: string;
  readonly qpc: string;
  readonly rasm: string;
  readonly search: string;
  readonly w: number;
}

/** A word entry before {@link buildPageWordsJson} assigns its page ordinal `w`. */
export interface PageWordFragment extends Omit<PageWordEntry, "w"> {
  /** `surah:ayah:word`. */
  readonly key: string;
}

export interface GlyphBBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** The part of a flattened subpath that word segmentation needs. */
export interface SegmentableSubpath {
  readonly bbox: GlyphBBox;
  readonly cx: number;
  readonly cy: number;
}

/** A base glyph with the diacritics/marks attached to it. */
export interface GlyphCluster<T extends SegmentableSubpath = SegmentableSubpath> {
  readonly bbox: GlyphBBox;
  readonly cx: number;
  readonly cy: number;
  readonly subs: readonly T[];
}

/** A base glyph spans at least this much horizontally or vertically. */
const BASE_GLYPH_MIN_SPAN = 2.2;

function bboxDist(x: number, y: number, b: GlyphBBox): number {
  const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
  const dy = y < b.minY ? b.minY - y : y > b.maxY ? y - b.maxY : 0;
  return Math.hypot(dx, dy);
}

function unionBBox(subs: readonly SegmentableSubpath[]): GlyphBBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const sub of subs) {
    minX = Math.min(minX, sub.bbox.minX);
    minY = Math.min(minY, sub.bbox.minY);
    maxX = Math.max(maxX, sub.bbox.maxX);
    maxY = Math.max(maxY, sub.bbox.maxY);
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  return { minX, minY, maxX, maxY };
}

function makeCluster<T extends SegmentableSubpath>(subs: readonly T[]): GlyphCluster<T> {
  const bbox = unionBBox(subs);
  return {
    bbox,
    cx: (bbox.minX + bbox.maxX) / 2,
    cy: (bbox.minY + bbox.maxY) / 2,
    subs,
  };
}

/**
 * Group subpaths into base glyphs plus their marks, in RTL reading order
 * (rightmost cluster first). Marks attach to the horizontally/euclidically
 * nearest base glyph.
 */
function clusterBaseGlyphs<T extends SegmentableSubpath>(subs: readonly T[]): GlyphCluster<T>[] {
  const bases: T[] = [];
  const marks: T[] = [];
  for (const sub of subs) {
    const width = sub.bbox.maxX - sub.bbox.minX;
    const height = sub.bbox.maxY - sub.bbox.minY;
    if (width >= BASE_GLYPH_MIN_SPAN || height >= BASE_GLYPH_MIN_SPAN) {
      bases.push(sub);
    } else {
      marks.push(sub);
    }
  }
  if (bases.length === 0) {
    return [];
  }
  const members: T[][] = bases.map((base) => [base]);
  for (const mark of marks) {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < bases.length; i += 1) {
      const dist = bboxDist(mark.cx, mark.cy, bases[i]!.bbox);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    members[best]!.push(mark);
  }
  return members
    .map((group) => makeCluster(group))
    .sort((a, b) => b.cx - a.cx || b.bbox.maxX - a.bbox.maxX || b.bbox.minX - a.bbox.minX);
}

function buildBuckets<T extends SegmentableSubpath>(
  clusters: readonly GlyphCluster<T>[],
  cutAfter: ReadonlySet<number>,
): GlyphCluster<T>[][] {
  const buckets: GlyphCluster<T>[][] = [];
  let current: GlyphCluster<T>[] = [];
  clusters.forEach((cluster, index) => {
    current.push(cluster);
    if (cutAfter.has(index)) {
      buckets.push(current);
      current = [];
    }
  });
  if (current.length > 0) {
    buckets.push(current);
  }
  return buckets;
}

/**
 * Split clusters into exactly `bucketCount` non-empty buckets, placing cuts
 * as close as possible to equal cumulative horizontal span.
 */
function partitionClustersBySpan<T extends SegmentableSubpath>(
  clusters: readonly GlyphCluster<T>[],
  bucketCount: number,
): GlyphCluster<T>[][] {
  const n = clusters.length;
  const k = Math.min(bucketCount, n);
  if (k <= 1) {
    return [[...clusters]];
  }
  const widths = clusters.map((cluster) => Math.max(0, cluster.bbox.maxX - cluster.bbox.minX));
  const total = widths.reduce((sum, width) => sum + width, 0);
  const cuts = new Set<number>();
  let accumulated = 0;
  for (let i = 0; i < n - 1 && cuts.size < k - 1; i += 1) {
    accumulated += widths[i]!;
    const cutIndex = cuts.size;
    const reached = total > 0
      ? accumulated >= (total * (cutIndex + 1)) / k
      : i + 1 >= Math.round((n * (cutIndex + 1)) / k);
    const latestBoundary = n - k + cutIndex;
    if (reached || i >= latestBoundary) {
      cuts.add(i);
    }
  }
  return buildBuckets(clusters, cuts);
}

/**
 * Segment one ayah fragment's subpaths into `expectedWordCount` word buckets
 * in RTL reading order. Never throws and never returns an empty bucket: a
 * degenerate fragment falls back to fewer buckets than requested.
 */
export function segmentFragmentSubpathsIntoWords<T extends SegmentableSubpath>(
  subs: readonly T[],
  expectedWordCount: number,
): T[][] {
  if (subs.length === 0) {
    return [];
  }
  if (expectedWordCount <= 1) {
    return [[...subs]];
  }
  const clusters = clusterBaseGlyphs(subs);
  if (clusters.length <= 1) {
    return [[...subs]];
  }
  if (clusters.length < expectedWordCount) {
    return clusters.map((cluster) => [...cluster.subs]);
  }
  const gaps = clusters
    .slice(0, -1)
    .map((cluster, index) => ({
      gap: cluster.bbox.minX - clusters[index + 1]!.bbox.maxX,
      index,
    }))
    .filter((candidate) => candidate.gap > 0)
    .sort((a, b) => b.gap - a.gap || a.index - b.index)
    .slice(0, expectedWordCount - 1);
  const buckets = gaps.length === expectedWordCount - 1
    ? buildBuckets(clusters, new Set(gaps.map((candidate) => candidate.index)))
    : partitionClustersBySpan(clusters, expectedWordCount);
  return buckets.map((bucket) => bucket.flatMap((cluster) => [...cluster.subs]));
}

/**
 * Build a page word sidecar from word fragments in page reading order,
 * numbering `w` 1..n across the page.
 */
export function buildPageWordsJson(
  pageFragments: readonly PageWordFragment[],
): Record<string, PageWordEntry> {
  const out: Record<string, PageWordEntry> = {};
  let w = 0;
  for (const fragment of pageFragments) {
    if (out[fragment.key]) {
      continue;
    }
    w += 1;
    out[fragment.key] = {
      rasm_uthmani: fragment.rasm_uthmani,
      rasm_imlai: fragment.rasm_imlai,
      qpc: fragment.qpc,
      rasm: fragment.rasm,
      search: fragment.search,
      w,
    };
  }
  return out;
}

const ARABIC_MARKS = /[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g;

/** Remove tatweel and the Quranic diacritic/mark ranges, keeping base letters. */
export function stripArabicMarks(text: string): string {
  return text.replace(ARABIC_MARKS, "");
}

/** The sidecar forms of one printed word. */
export function wordEntryFromText(text: string, rasmImlai: string | null): Omit<PageWordEntry, "w"> {
  const rasm = stripArabicMarks(text);
  return {
    rasm_uthmani: text,
    rasm_imlai: rasmImlai && rasmImlai.length > 0 ? rasmImlai : rasm,
    qpc: text,
    rasm,
    search: fold(text),
  };
}

/**
 * Every numbered ayah word of a quran-text muṣḥaf, keyed `surah:ayah`.
 * Unnumbered basmalah words are decorations in the source SVGs, so they are
 * skipped. `w` here is the ayah-local word index; a page sidecar renumbers it.
 */
export function wordsByAyahFromMushaf(mushaf: Mushaf): Map<string, PageWordEntry[]> {
  const byAyah = new Map<string, PageWordEntry[]>();
  for (const word of mushaf.all) {
    const ayah = word.ayah;
    if (!ayah || word.index === null) {
      continue;
    }
    const key = `${ayah.surah.number}:${ayah.number}`;
    let list = byAyah.get(key);
    if (!list) {
      list = [];
      byAyah.set(key, list);
    }
    list.push({ ...wordEntryFromText(word.text, word.rasm_imlai), w: word.index });
  }
  return byAyah;
}
