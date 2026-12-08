import {
  groupSubpathsIntoGlyphClusters,
  isBaseGlyph,
  type SegmentableSubpath,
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

/**
 * Build the letters page for one words page: every word's paths grouped into
 * letters taken from its `qpc` spelling, in spelling order. Paths keep the
 * exact `d` of the words page, so the letter layer maps them uncut.
 */
function buildLetterWord(key: string, qpc: string, paths: readonly WordSubpath[]): string {
  const clusters = groupSubpathsIntoGlyphClusters(paths);
  const base = baseLetterOffsets(qpc);
  const children: string[] = [];
  const n = Math.min(clusters.length, base.length);
  if (n > 0) {
    for (let i = 0; i < n; i += 1) {
      const cluster = clusters[i]!;
      const members = [...cluster.subs];
      if (i === n - 1) {
        for (const extra of clusters.slice(n)) {
          members.push(...extra.subs);
        }
      }
      const at = base[i]!;
      const inner = members
        .map((sub) => `<path data-kind="${isBaseGlyph(sub) ? "body" : "mark"}" d="${sub.d}"/>`)
        .join("");
      children.push(
        `<g class="letter" data-text="${escapeAttr(at.char)}" data-index="${i}" data-at="${at.at}">${inner}</g>`,
      );
    }
  } else {
    for (const path of paths) {
      children.push(`<path data-kind="mark" d="${path.d}"/>`);
    }
  }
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
    return buildLetterWord(key, qpc, paths);
  });
}

/** The per-page index that `qvp-convert letters` reads for both archives. */
export function buildWordsIndexJson(words: Record<string, { qpc: string }>): string {
  return JSON.stringify({
    words: Object.entries(words).map(([word_key, entry]) => ({ word_key, qpc: entry.qpc })),
  });
}
