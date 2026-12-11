import {
  flattenedPathBounds,
  isBaseGlyph,
  mergeContainedSubpaths,
  mergeOverSplitClusters,
  partitionLettersAcrossComponents,
  splitJoinedSubpathByFontMetricsIndexed,
  splitPathDataIntoSubpaths,
  type GlyphBBox,
  type GlyphCluster,
  type SegmentableSubpath,
  type SplittableSubpath,
} from "./riwayatWordSegmentation";

/** A path of a word as the words SVG drew it, with its `d`. */
interface WordSubpath extends SegmentableSubpath {
  readonly d: string;
}

const NUMBER_RE = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

/** Bounding box and centre of an absolute-coordinate path's points. */
export function pathBounds(d: string): SegmentableSubpath {
  const nums = (d.match(NUMBER_RE) ?? []).map(Number);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = nums[i]!;
    const y = nums[i + 1]!;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) {
    return { bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, cx: 0, cy: 0 };
  }
  const bbox = { minX, minY, maxX, maxY };
  return { bbox, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

/** Characters that are marks or connectors, not base letters. */
const NON_LETTER = /[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/u;

/**
 * The base letters of a `qpc` word, with their code-point offsets (the unit
 * the letter layer and `Sel.wordChars` use).
 */
export function baseLetterOffsets(qpc: string): { at: number; char: string }[] {
  const out: { at: number; char: string }[] = [];
  let at = 0;
  for (const char of qpc) {
    if (!NON_LETTER.test(char)) {
      out.push({ at, char });
    }
    at += 1;
  }
  return out;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unionBounds(subs: readonly SegmentableSubpath[]): GlyphBBox {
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

/** Command budget per piece; QVL1 allows at most 512 commands per piece. */
const MAX_PIECE_COMMANDS_BUDGET = 384;

/** Pieces per source body are capped at 64 in QVL1, so a letter's subpaths coalesce. */
function countPathCommands(d: string): number {
  return (d.match(/[MLHVCSQTAZ]/g) ?? []).length;
}

function coalescePieces(ds: readonly string[]): string[] {
  const pieces: string[] = [];
  let current = "";
  let commands = 0;
  for (const d of ds) {
    const count = countPathCommands(d);
    if (current && commands + count > MAX_PIECE_COMMANDS_BUDGET) {
      pieces.push(current);
      current = "";
      commands = 0;
    }
    current += d;
    commands += count;
  }
  if (current) {
    pieces.push(current);
  }
  return pieces;
}

/** Per-base-letter advance widths for a `qpc` word, in spelling order. */
export type LetterAdvancesProvider = (qpc: string) => readonly number[] | null;

function markAttachmentDist(mark: SegmentableSubpath, target: GlyphBBox): number {
  const dx = mark.cx < target.minX ? target.minX - mark.cx : mark.cx > target.maxX ? mark.cx - target.maxX : 0;
  const dy = mark.cy < target.minY ? target.minY - mark.cy : mark.cy > target.maxY ? mark.cy - target.maxY : 0;
  return Math.hypot(dx, dy);
}

function pickHostLetterForMark(
  mark: SegmentableSubpath,
  letterBodyBoxes: ReadonlyMap<number, GlyphBBox>,
): number {
  let bestIndex = 0;
  let bestOverlap = -Infinity;
  let bestDist = Infinity;
  for (const [index, box] of letterBodyBoxes) {
    const overlap = Math.min(mark.bbox.maxX, box.maxX) - Math.max(mark.bbox.minX, box.minX);
    const dist = markAttachmentDist(mark, box);
    if (
      overlap > bestOverlap + 1e-6 ||
      (Math.abs(overlap - bestOverlap) <= 1e-6 && dist < bestDist)
    ) {
      bestOverlap = overlap;
      bestDist = dist;
      bestIndex = index;
    }
  }
  return bestIndex;
}

/**
 * Build the letters page for one words page: every word's subpaths grouped
 * into letters taken from its `qpc` spelling, in spelling order. The words
 * page joins a word's glyphs into one path, so no letter path can map uncut;
 * every emitted path is a `data-cut="1"` piece of that word body outline.
 * Glyph clusters map 1:1 when counts match, merge down when over-split, and
 * joined strokes are split at font-guided X boundaries when under-split.
 */
function buildLetterWord(
  key: string,
  qpc: string,
  paths: readonly WordSubpath[],
  letterAdvances?: LetterAdvancesProvider,
): string {
  const base = baseLetterOffsets(qpc);
  const subpaths: SplittableSubpath[] = paths.flatMap((path) =>
    splitPathDataIntoSubpaths(path.d).map((d) => ({ d, ...flattenedPathBounds(d) })),
  );
  const children: string[] = [];
  if (base.length === 0 || subpaths.length === 0) {
    for (const path of paths) {
      children.push(`<path data-kind="mark" d="${path.d}"/>`);
    }
    return `<g class="word" data-word-key="${key}">${children.join("")}</g>`;
  }

  const provided = letterAdvances?.(qpc);
  const advances = provided && provided.length === base.length
    ? [...provided]
    : Array.from({ length: base.length }, () => 1);
  const membersByLetter = new Map<number, string[]>();
  const bodySubsByLetter = new Map<number, SegmentableSubpath[]>();
  const emitBody = (letterIndex: number, sub: SplittableSubpath): void => {
    const list = membersByLetter.get(letterIndex) ?? [];
    list.push(...(sub.ds ?? [sub.d]));
    membersByLetter.set(letterIndex, list);
    const boxes = bodySubsByLetter.get(letterIndex) ?? [];
    boxes.push(sub);
    bodySubsByLetter.set(letterIndex, boxes);
  };

  const rawBodies = subpaths.filter((sub) => isBaseGlyph(sub));
  const effectiveBodies = rawBodies.length > 0 ? rawBodies : subpaths;
  const marks = rawBodies.length > 0 ? subpaths.filter((sub) => !isBaseGlyph(sub)) : [];
  const bodyComponents = mergeContainedSubpaths(effectiveBodies);

  if (bodyComponents.length >= base.length) {
    const clusters: GlyphCluster<SplittableSubpath>[] = bodyComponents.map((comp) => ({
      bbox: comp.bbox,
      cx: comp.cx,
      cy: comp.cy,
      subs: [comp],
    }));
    const merged = clusters.length > base.length
      ? mergeOverSplitClusters(clusters, base.length)
      : clusters;
    merged.forEach((cluster, index) => {
      for (const sub of cluster.subs) {
        emitBody(index, sub);
      }
    });
  } else {
    const counts = partitionLettersAcrossComponents(
      bodyComponents.map((comp) => Math.max(0.1, comp.bbox.maxX - comp.bbox.minX)),
      advances,
    );
    let letterOffset = 0;
    bodyComponents.forEach((comp, compIdx) => {
      const count = counts[compIdx] ?? 1;
      if (count <= 1) {
        emitBody(letterOffset, comp);
      } else {
        const pieces = splitJoinedSubpathByFontMetricsIndexed(
          comp,
          count,
          advances.slice(letterOffset, letterOffset + count),
        );
        for (const { slabIndex, piece } of pieces) {
          emitBody(letterOffset + slabIndex, piece);
        }
      }
      letterOffset += count;
    });
  }

  if (marks.length > 0) {
    const letterBodyBoxes = new Map<number, GlyphBBox>();
    for (const [index, subs] of bodySubsByLetter) {
      letterBodyBoxes.set(index, unionBounds(subs));
    }
    for (const mark of marks) {
      const hostIndex = pickHostLetterForMark(mark, letterBodyBoxes);
      const list = membersByLetter.get(hostIndex) ?? [];
      list.push(mark.d);
      membersByLetter.set(hostIndex, list);
    }
  }

  base.forEach((at, index) => {
    const members = membersByLetter.get(index);
    if (!members || members.length === 0) {
      return;
    }
    const inner = coalescePieces(members)
      .map((d) => `<path data-kind="body" data-cut="1" d="${d}"/>`)
      .join("");
    children.push(
      `<g class="letter" data-text="${escapeAttr(at.char)}" data-index="${index}" data-at="${at.at}">${inner}</g>`,
    );
  });
  return `<g class="word" data-word-key="${key}">${children.join("")}</g>`;
}

const WORD_RE = /<g class="word" data-word-key="([^"]+)">([\s\S]*?)<\/g>/g;
const PATH_RE = /<path\b[^>]*\bd="([^"]*)"[^>]*\/>/g;

/**
 * Turn a preprocessed words page into its letters page. Words missing from
 * `qpcByWordKey` are left as they are.
 */
export function buildLettersSvg(
  segmentedSvg: string,
  qpcByWordKey: ReadonlyMap<string, string>,
  letterAdvances?: LetterAdvancesProvider,
): string {
  return segmentedSvg.replace(WORD_RE, (whole, key: string, inner: string) => {
    const qpc = qpcByWordKey.get(key);
    if (qpc === undefined) {
      return whole;
    }
    const paths: WordSubpath[] = [...inner.matchAll(PATH_RE)].map((match) => {
      const d = match[1]!;
      return { d, ...pathBounds(d) };
    });
    if (paths.length === 0) {
      return whole;
    }
    return buildLetterWord(key, qpc, paths, letterAdvances);
  });
}

/** The per-page index that `qvp-convert letters` reads for both archives. */
export function buildWordsIndexJson(words: Record<string, { qpc: string }>): string {
  return JSON.stringify({
    words: Object.entries(words).map(([word_key, entry]) => ({ word_key, qpc: entry.qpc })),
  });
}
