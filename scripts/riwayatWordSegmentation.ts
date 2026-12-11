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

/** A base glyph spans at least this much vertically in a 345×550 page viewBox. */
const BASE_GLYPH_MIN_HEIGHT = 3.5;

/** True when a subpath is a base glyph rather than a diacritic/mark. */
export function isBaseGlyph(sub: SegmentableSubpath): boolean {
  return sub.bbox.maxY - sub.bbox.minY >= BASE_GLYPH_MIN_HEIGHT;
}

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
export function groupSubpathsIntoGlyphClusters<T extends SegmentableSubpath>(
  subs: readonly T[],
): GlyphCluster<T>[] {
  const bases: T[] = [];
  const marks: T[] = [];
  for (const sub of subs) {
    if (isBaseGlyph(sub)) {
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
  const clusters = groupSubpathsIntoGlyphClusters(subs);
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
 * Every numbered ayah word of a quran-text muṣḥaf, keyed `surah:ayah` in the
 * edition's own count (the count of the source SVGs). Unnumbered basmalah
 * words are decorations in the source SVGs, so they are skipped. `w` here is
 * the ayah-local word index; a page sidecar renumbers it.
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

/**
 * Split one ayah's words across two ayahs of the source SVG's count. Used
 * where an edition's printed count differs from quran-text's: Douri's SVG
 * splits Al-Mulk's last ayah (30 in quran-text) into 30 (first 3 words) and
 * 31 (remaining 7), verified against the page 564 fragment subpath counts.
 */
export function splitAyahWords(
  byAyah: Map<string, PageWordEntry[]>,
  fromKey: string,
  firstAyahWordCount: number,
  secondKey: string,
): void {
  const words = byAyah.get(fromKey);
  if (!words || words.length <= firstAyahWordCount) {
    return;
  }
  const second = words.slice(firstAyahWordCount).map((entry, index) => ({ ...entry, w: index + 1 }));
  byAyah.set(fromKey, words.slice(0, firstAyahWordCount));
  byAyah.set(secondKey, second);
}

/**
 * Merge clusters down to `baseCount` when glyph strokes outnumber base
 * letters (audit: the common case — inner contours and elongated marks are
 * classified as base glyphs). Merge order: a cluster contained in another's
 * bbox (an inner contour) joins its container; a mark-like cluster (short,
 * e.g. a fatḥah stroke) joins the neighbour it overlaps most in X; anything
 * left merges with its horizontally closest neighbour.
 */
export function mergeOverSplitClusters<T extends SegmentableSubpath>(
  clusters: readonly GlyphCluster<T>[],
  baseCount: number,
): GlyphCluster<T>[] {
  const merged = clusters.map((cluster) => makeCluster([...cluster.subs]));
  const mergeAt = (keep: number, drop: number): void => {
    merged[keep] = makeCluster([...merged[keep]!.subs, ...merged[drop]!.subs]);
    merged.splice(drop, 1);
  };
  while (merged.length > baseCount && merged.length > 1) {
    // 1. Contained cluster (inner contour) into its smallest container.
    let contained: { inner: number; outer: number } | null = null;
    let smallestOuterArea = Infinity;
    for (let i = 0; i < merged.length; i += 1) {
      for (let j = 0; j < merged.length; j += 1) {
        if (i === j) continue;
        const inner = merged[i]!.bbox;
        const outer = merged[j]!.bbox;
        const inside =
          inner.minX >= outer.minX - 0.5 && inner.maxX <= outer.maxX + 0.5 &&
          inner.minY >= outer.minY - 0.5 && inner.maxY <= outer.maxY + 0.5;
        if (!inside) continue;
        const area = (outer.maxX - outer.minX) * (outer.maxY - outer.minY);
        if (area < smallestOuterArea) {
          smallestOuterArea = area;
          contained = { inner: i, outer: j };
        }
      }
    }
    if (contained) {
      mergeAt(contained.outer, contained.inner);
      continue;
    }
    // 2. Mark-like cluster (height below letter strokes) into its largest X-overlap neighbour.
    const markIndex = merged.findIndex(
      (cluster) => cluster.bbox.maxY - cluster.bbox.minY < 3.5,
    );
    if (markIndex >= 0) {
      const mark = merged[markIndex]!.bbox;
      let best = -1;
      let bestOverlap = -Infinity;
      for (const neighbour of [markIndex - 1, markIndex + 1]) {
        if (neighbour < 0 || neighbour >= merged.length) continue;
        const b = merged[neighbour]!.bbox;
        const overlap = Math.min(mark.maxX, b.maxX) - Math.max(mark.minX, b.minX);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          best = neighbour;
        }
      }
      if (best >= 0) {
        // Merge into the earlier index to keep RTL order stable.
        mergeAt(Math.min(best, markIndex), Math.max(best, markIndex));
        continue;
      }
    }
    // 3. Horizontally closest adjacent pair (clusters are in RTL order).
    let bestIndex = 0;
    let bestGap = Infinity;
    for (let i = 0; i + 1 < merged.length; i += 1) {
      const gap = merged[i]!.bbox.minX - merged[i + 1]!.bbox.maxX;
      if (gap < bestGap) {
        bestGap = gap;
        bestIndex = i;
      }
    }
    const replacement = makeCluster([...merged[bestIndex]!.subs, ...merged[bestIndex + 1]!.subs]);
    merged.splice(bestIndex, 2, replacement);
  }
  return merged;
}

/** A subpath carrying its path data, as the letter layer splits it. */
export interface SplittableSubpath extends SegmentableSubpath {
  readonly d: string;
  readonly ds?: readonly string[];
}

export interface PathPoint {
  readonly x: number;
  readonly y: number;
}

/** Split joined path data into one `d` per subpath (each starting at `M`/`m`). */
export function splitPathDataIntoSubpaths(d: string): string[] {
  const starts: number[] = [];
  const re = /[Mm]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(d)) !== null) {
    starts.push(match.index);
  }
  if (starts.length <= 1) {
    return d.trim().length > 0 ? [d] : [];
  }
  return starts
    .map((start, index) => d.slice(start, starts[index + 1] ?? d.length).trim())
    .filter((part) => part.length > 0);
}

function pointLineDist(p: PathPoint, a: PathPoint, b: PathPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

function flattenCubic(p0: PathPoint, p1: PathPoint, p2: PathPoint, p3: PathPoint, out: PathPoint[], depth: number): void {
  if (depth >= 10 || (pointLineDist(p1, p0, p3) <= 0.05 && pointLineDist(p2, p0, p3) <= 0.05)) {
    out.push(p3);
    return;
  }
  const mid = (a: PathPoint, b: PathPoint): PathPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const q0 = mid(p0, p1);
  const q1 = mid(p1, p2);
  const q2 = mid(p2, p3);
  const r0 = mid(q0, q1);
  const r1 = mid(q1, q2);
  const m = mid(r0, r1);
  flattenCubic(p0, q0, r0, m, out, depth + 1);
  flattenCubic(m, r1, q2, p3, out, depth + 1);
}

function flattenQuad(p0: PathPoint, p1: PathPoint, p2: PathPoint, out: PathPoint[], depth: number): void {
  if (depth >= 10 || pointLineDist(p1, p0, p2) <= 0.05) {
    out.push(p2);
    return;
  }
  const mid = (a: PathPoint, b: PathPoint): PathPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const q0 = mid(p0, p1);
  const q1 = mid(p1, p2);
  const m = mid(q0, q1);
  flattenQuad(p0, q0, m, out, depth + 1);
  flattenQuad(m, q1, p2, out, depth + 1);
}

/** Flattened rings of a path's subpaths: one point ring per `M..Z` subpath. */
export function flattenPathRings(d: string): PathPoint[][] {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
  const rings: PathPoint[][] = [];
  let ring: PathPoint[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let pcx = 0;
  let pcy = 0;
  let pqx = 0;
  let pqy = 0;
  let prevCubic = false;
  let prevQuad = false;
  let cmd = "";
  let i = 0;
  const num = (): number => {
    const v = Number(tokens[i]);
    i += 1;
    return Number.isNaN(v) ? 0 : v;
  };
  const flush = (): void => {
    if (ring.length > 0) {
      rings.push(ring);
    }
    ring = [];
  };
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (/^[A-Za-z]$/.test(tok)) {
      cmd = tok;
      i += 1;
      if (cmd === "Z" || cmd === "z") {
        flush();
        cx = sx;
        cy = sy;
        prevCubic = false;
        prevQuad = false;
        cmd = "";
      }
      continue;
    }
    if (!cmd) {
      i += 1;
      continue;
    }
    const rel = cmd >= "a" && cmd <= "z";
    const up = cmd.toUpperCase();
    const pt = (x: number, y: number): PathPoint => (rel ? { x: x + cx, y: y + cy } : { x, y });
    if (up === "M") {
      const p = pt(num(), num());
      flush();
      ring = [p];
      cx = p.x;
      cy = p.y;
      sx = p.x;
      sy = p.y;
      cmd = rel ? "l" : "L";
      prevCubic = false;
      prevQuad = false;
    } else if (up === "L") {
      const p = pt(num(), num());
      ring.push(p);
      cx = p.x;
      cy = p.y;
      prevCubic = false;
      prevQuad = false;
    } else if (up === "H") {
      const x = rel ? num() + cx : num();
      ring.push({ x, y: cy });
      cx = x;
      prevCubic = false;
      prevQuad = false;
    } else if (up === "V") {
      const y = rel ? num() + cy : num();
      ring.push({ x: cx, y });
      cy = y;
      prevCubic = false;
      prevQuad = false;
    } else if (up === "C") {
      const p1 = pt(num(), num());
      const p2 = pt(num(), num());
      const p3 = pt(num(), num());
      flattenCubic({ x: cx, y: cy }, p1, p2, p3, ring, 0);
      pcx = p2.x;
      pcy = p2.y;
      prevCubic = true;
      prevQuad = false;
      cx = p3.x;
      cy = p3.y;
    } else if (up === "S") {
      const p2 = pt(num(), num());
      const p3 = pt(num(), num());
      const p1 = prevCubic ? { x: 2 * cx - pcx, y: 2 * cy - pcy } : { x: cx, y: cy };
      flattenCubic({ x: cx, y: cy }, p1, p2, p3, ring, 0);
      pcx = p2.x;
      pcy = p2.y;
      prevCubic = true;
      prevQuad = false;
      cx = p3.x;
      cy = p3.y;
    } else if (up === "Q") {
      const p1 = pt(num(), num());
      const p2 = pt(num(), num());
      flattenQuad({ x: cx, y: cy }, p1, p2, ring, 0);
      pqx = p1.x;
      pqy = p1.y;
      prevQuad = true;
      prevCubic = false;
      cx = p2.x;
      cy = p2.y;
    } else if (up === "T") {
      const p2 = pt(num(), num());
      const p1 = prevQuad ? { x: 2 * cx - pqx, y: 2 * cy - pqy } : { x: cx, y: cy };
      flattenQuad({ x: cx, y: cy }, p1, p2, ring, 0);
      pqx = p1.x;
      pqy = p1.y;
      prevQuad = true;
      prevCubic = false;
      cx = p2.x;
      cy = p2.y;
    } else if (up === "A") {
      const rx = Math.abs(num());
      const ry = Math.abs(num());
      num();
      const large = num() !== 0;
      const sweep = num() !== 0;
      const p3 = pt(num(), num());
      const from: PathPoint = { x: cx, y: cy };
      if (rx > 0 && ry > 0 && (from.x !== p3.x || from.y !== p3.y)) {
        const dx = (from.x - p3.x) / 2;
        const dy = (from.y - p3.y) / 2;
        const lambda = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
        const scale = lambda > 1 ? Math.sqrt(lambda) : 1;
        const erx = rx * scale;
        const ery = ry * scale;
        const numSq = erx * erx * ery * ery - erx * erx * dy * dy - ery * ery * dx * dx;
        const co = (large === sweep ? 1 : -1) * (numSq > 0 ? Math.sqrt(numSq / (erx * erx * ery * ery + numSq)) : 0);
        const ccx = co * (erx * dy) / ery + (from.x + p3.x) / 2;
        const ccy = co * (-ery * dx) / erx + (from.y + p3.y) / 2;
        const angle = (px: number, py: number): number => {
          const ux = (px - ccx) / erx;
          const uy = (py - ccy) / ery;
          return Math.atan2(uy, ux);
        };
        let delta = angle(p3.x, p3.y) - angle(from.x, from.y);
        if (!sweep && delta > 0) delta -= 2 * Math.PI;
        if (sweep && delta < 0) delta += 2 * Math.PI;
        const steps = Math.max(2, Math.ceil(Math.abs(delta) / (Math.PI / 12)));
        for (let s = 1; s <= steps; s += 1) {
          const a = angle(from.x, from.y) + (delta * s) / steps;
          ring.push({ x: ccx + erx * Math.cos(a), y: ccy + ery * Math.sin(a) });
        }
      } else {
        ring.push(p3);
      }
      cx = p3.x;
      cy = p3.y;
      prevCubic = false;
      prevQuad = false;
    } else {
      i += 1;
    }
  }
  flush();
  return rings.filter((candidate) => candidate.length > 0);
}

function fmtPathNum(n: number): string {
  const r = Math.round(n * 10000) / 10000;
  return String(Object.is(r, -0) ? 0 : r);
}

function ringToPathD(ring: readonly PathPoint[]): string {
  if (ring.length === 0) {
    return "";
  }
  const [first, ...rest] = ring;
  return `M${fmtPathNum(first!.x)} ${fmtPathNum(first!.y)}` + rest.map((p) => `L${fmtPathNum(p.x)} ${fmtPathNum(p.y)}`).join("") + "Z";
}

function polygonArea(ring: readonly PathPoint[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) / 2;
}

function clipRingHalfPlane(ring: readonly PathPoint[], keep: (p: PathPoint) => boolean, cross: (a: PathPoint, b: PathPoint) => PathPoint): PathPoint[] {
  const out: PathPoint[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const curr = ring[i]!;
    const prev = ring[(i + ring.length - 1) % ring.length]!;
    const currIn = keep(curr);
    const prevIn = keep(prev);
    if (currIn) {
      if (!prevIn) {
        out.push(cross(prev, curr));
      }
      out.push(curr);
    } else if (prevIn) {
      out.push(cross(prev, curr));
    }
  }
  return out;
}

/** Clip one flattened ring to the vertical slab `[minX, maxX]`. */
export function clipRingToSlab(ring: readonly PathPoint[], minX: number, maxX: number): PathPoint[] {
  const atX = (x: number) => (a: PathPoint, b: PathPoint): PathPoint => {
    const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
    return { x, y: a.y + (b.y - a.y) * t };
  };
  const right = clipRingHalfPlane(ring, (p) => p.x <= maxX, atX(maxX));
  return clipRingHalfPlane(right, (p) => p.x >= minX, atX(minX));
}

/** Vertical slabs for base letters in spelling (RTL) order, from advance widths. */
export function computeLetterSlabs(
  bbox: GlyphBBox,
  advances: readonly number[],
): { readonly minX: number; readonly maxX: number }[] {
  const total = advances.reduce((sum, adv) => sum + Math.max(0, adv), 0);
  const width = Math.max(0, bbox.maxX - bbox.minX);
  const slabs: { minX: number; maxX: number }[] = [];
  let cursor = bbox.maxX;
  advances.forEach((adv, index) => {
    const share = total > 0 ? Math.max(0, adv) / total : 1 / advances.length;
    const slabWidth = index === advances.length - 1 ? cursor - bbox.minX : width * share;
    slabs.push({ minX: cursor - slabWidth, maxX: cursor });
    cursor -= slabWidth;
  });
  return slabs;
}

/** Index of the slab containing `x`, or the nearest slab when outside all. */
export function slabIndexAt(slabs: readonly { readonly minX: number; readonly maxX: number }[], x: number): number {
  for (let i = 0; i < slabs.length; i += 1) {
    if (x >= slabs[i]!.minX && x <= slabs[i]!.maxX) {
      return i;
    }
  }
  let best = 0;
  let bestDist = Infinity;
  slabs.forEach((slab, index) => {
    const dist = x < slab.minX ? slab.minX - x : x > slab.maxX ? x - slab.maxX : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = index;
    }
  });
  return best;
}

/** Bounds of a path from its flattened curve points (not control points). */
export function flattenedPathBounds(d: string): SegmentableSubpath {
  const rings = flattenPathRings(d);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  if (!Number.isFinite(minX)) {
    return { bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, cx: 0, cy: 0 };
  }
  const bbox = { minX, minY, maxX, maxY };
  return { bbox, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

/** Minimum polygon area (in page units²) to keep a clipped piece; drops grazing slivers. */
const MIN_CLIPPED_PIECE_AREA = 0.02;

/**
 * Merge any subpath whose bbox is contained inside another subpath's bbox
 * (inner counter holes of م, و, ه, ع, ص, ط, ف, ق) into its smallest enclosing
 * outer subpath so outer contours and holes are clipped/assigned together.
 */
export function mergeContainedSubpaths(subs: readonly SplittableSubpath[]): SplittableSubpath[] {
  if (subs.length <= 1) {
    return [...subs];
  }
  const parent = new Array<number>(subs.length).fill(-1);
  for (let i = 0; i < subs.length; i += 1) {
    const inner = subs[i]!.bbox;
    const innerArea = Math.max(0, inner.maxX - inner.minX) * Math.max(0, inner.maxY - inner.minY);
    let bestOuter = -1;
    let bestArea = Infinity;
    for (let j = 0; j < subs.length; j += 1) {
      if (i === j) continue;
      const outer = subs[j]!.bbox;
      const outerArea = Math.max(0, outer.maxX - outer.minX) * Math.max(0, outer.maxY - outer.minY);
      if (outerArea <= innerArea) continue;
      const inside =
        inner.minX >= outer.minX - 0.5 &&
        inner.maxX <= outer.maxX + 0.5 &&
        inner.minY >= outer.minY - 0.5 &&
        inner.maxY <= outer.maxY + 0.5;
      if (inside && outerArea < bestArea) {
        bestArea = outerArea;
        bestOuter = j;
      }
    }
    parent[i] = bestOuter;
  }
  const resolveRoot = (idx: number): number => {
    let cur = idx;
    const seen = new Set<number>();
    while (parent[cur] !== -1 && !seen.has(cur)) {
      seen.add(cur);
      cur = parent[cur]!;
    }
    return cur;
  };
  const grouped = new Map<number, SplittableSubpath[]>();
  for (let i = 0; i < subs.length; i += 1) {
    const root = resolveRoot(i);
    const list = grouped.get(root) ?? [];
    list.push(subs[i]!);
    grouped.set(root, list);
  }
  const out: SplittableSubpath[] = [];
  for (const [root, group] of grouped) {
    if (group.length === 1) {
      out.push(group[0]!);
    } else {
      const host = subs[root]!;
      const ds = [host.d, ...group.filter((item) => item !== host).flatMap((item) => item.ds ?? [item.d])];
      out.push({
        d: ds.join(""),
        ds,
        bbox: host.bbox,
        cx: host.cx,
        cy: host.cy,
      });
    }
  }
  return out.sort((a, b) => b.cx - a.cx || b.bbox.maxX - a.bbox.maxX || b.bbox.minX - a.bbox.minX);
}

/**
 * Partition `advances.length` base letters across `componentWidths.length` RTL
 * body components (each receiving >= 1 letter), matching width shares to
 * font-advance shares via dynamic programming.
 */
export function partitionLettersAcrossComponents(
  componentWidths: readonly number[],
  advances: readonly number[],
): number[] {
  const k = componentWidths.length;
  const n = advances.length;
  if (k === 0) return [];
  if (k === 1) return [n];
  if (k >= n) return Array.from({ length: k }, () => 1);

  const totalW = componentWidths.reduce((s, w) => s + Math.max(0.1, w), 0);
  const totalA = advances.reduce((s, a) => s + Math.max(0.1, a), 0);
  const prefA = [0];
  for (let i = 0; i < n; i += 1) {
    prefA.push(prefA[i]! + Math.max(0.1, advances[i]!));
  }

  const dp: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(Infinity));
  const choice: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(0));
  dp[0]![0] = 0;

  for (let c = 1; c <= k; c += 1) {
    const wShare = Math.max(0.1, componentWidths[c - 1]!) / totalW;
    const minJ = c;
    const maxJ = n - (k - c);
    for (let j = minJ; j <= maxJ; j += 1) {
      for (let prev = c - 1; prev <= j - 1; prev += 1) {
        if (!Number.isFinite(dp[c - 1]![prev]!)) continue;
        const aShare = (prefA[j]! - prefA[prev]!) / totalA;
        const cost = dp[c - 1]![prev]! + Math.abs(wShare - aShare);
        if (cost < dp[c]![j]!) {
          dp[c]![j] = cost;
          choice[c]![j] = j - prev;
        }
      }
    }
  }

  const counts = new Array<number>(k).fill(1);
  let cur = n;
  for (let c = k; c >= 1; c -= 1) {
    const cnt = choice[c]![cur] || 1;
    counts[c - 1] = cnt;
    cur -= cnt;
  }
  return counts;
}

/**
 * Split a joined subpath into one piece per slab, returning each piece paired
 * with its 0-based `slabIndex` in `0..targetLetterCount - 1`.
 */
export function splitJoinedSubpathByFontMetricsIndexed(
  subpath: SplittableSubpath,
  targetLetterCount: number,
  fontMetrics: readonly number[],
): { readonly slabIndex: number; readonly piece: SplittableSubpath }[] {
  if (targetLetterCount <= 1) {
    return [{ slabIndex: 0, piece: subpath }];
  }
  const advances = fontMetrics.length === targetLetterCount
    ? fontMetrics
    : Array.from({ length: targetLetterCount }, () => 1);
  const rings = flattenPathRings(subpath.d);
  if (rings.length === 0) {
    return [{ slabIndex: 0, piece: subpath }];
  }
  const bounds = flattenedPathBounds(subpath.d);
  const slabs = computeLetterSlabs(bounds.bbox, advances);
  const pieces: { slabIndex: number; piece: SplittableSubpath }[] = [];
  slabs.forEach((slab, slabIndex) => {
    const clippedRings = rings
      .map((ring) => clipRingToSlab(ring, slab.minX, slab.maxX))
      .filter((ring) => ring.length >= 3 && polygonArea(ring) > MIN_CLIPPED_PIECE_AREA);
    if (clippedRings.length === 0) {
      return;
    }
    const ds = clippedRings.map(ringToPathD);
    const d = ds.join("");
    pieces.push({ slabIndex, piece: { d, ds, ...flattenedPathBounds(d) } });
  });
  return pieces.length > 0 ? pieces : [{ slabIndex: 0, piece: subpath }];
}

/**
 * Split a subpath that joins several base letters into one closed piece per
 * letter, in RTL spelling order. Cut X positions come from `fontMetrics`
 * (per-letter advance widths for the letters this subpath spans).
 */
export function splitJoinedSubpathByFontMetrics(
  subpath: SplittableSubpath,
  targetLetterCount: number,
  fontMetrics: readonly number[],
): SplittableSubpath[] {
  return splitJoinedSubpathByFontMetricsIndexed(subpath, targetLetterCount, fontMetrics).map((entry) => entry.piece);
}
