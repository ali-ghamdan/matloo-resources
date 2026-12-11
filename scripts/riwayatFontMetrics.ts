import { readFileSync } from "node:fs";
import * as hb from "harfbuzzjs";
import * as opentype from "opentype.js";
import { baseLetterOffsets } from "./riwayatLetterLayer";

/**
 * Per-base-letter advance widths of `qpc` words, shaped with a riwayah layout
 * font. Advances are in spelling (RTL) order, one entry per base letter.
 * Results are cached per word; unknown or degenerate shaping returns `null`
 * so callers fall back to proportional boundaries.
 */
export function createFontLetterAdvances(
  fontPath: string,
): (qpc: string) => number[] | null {
  const bytes = readFileSync(fontPath);
  const face = new hb.Face(new hb.Blob(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
  const font = new hb.Font(face);
  let otFont: opentype.Font | null = null;
  try {
    otFont = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  } catch {
    otFont = null;
  }
  const cache = new Map<string, number[] | null>();

  const fromHarfBuzz = (qpc: string, baseCount: number): number[] | null => {
    const buffer = new hb.Buffer();
    buffer.addText(qpc);
    buffer.guessSegmentProperties();
    hb.shape(font, buffer);
    const infos = buffer.getGlyphInfos();
    const positions = buffer.getGlyphPositions();
    const base = baseLetterOffsets(qpc);
    const advances = new Array<number>(baseCount).fill(0);
    infos.forEach((info, index) => {
      const advance = positions[index]?.xAdvance ?? 0;
      if (advance === 0) {
        return;
      }
      let letterIndex = base.findIndex((entry) => entry.at === info.cluster);
      if (letterIndex < 0) {
        for (let b = base.length - 1; b >= 0; b -= 1) {
          if (base[b]!.at <= info.cluster) {
            letterIndex = b;
            break;
          }
        }
      }
      if (letterIndex >= 0) {
        advances[letterIndex] = (advances[letterIndex] ?? 0) + advance;
      }
    });
    return normalizeAdvances(advances);
  };

  const fromOpenType = (qpc: string, baseCount: number): number[] | null => {
    if (!otFont) {
      return null;
    }
    const base = baseLetterOffsets(qpc);
    const advances = base.map((entry) => otFont!.charToGlyph(entry.char).advanceWidth ?? 0);
    void baseCount;
    return normalizeAdvances(advances);
  };

  return (qpc: string): number[] | null => {
    const cached = cache.get(qpc);
    if (cached !== undefined) {
      return cached;
    }
    const baseCount = baseLetterOffsets(qpc).length;
    let result: number[] | null = null;
    if (baseCount > 0) {
      try {
        result = fromHarfBuzz(qpc, baseCount);
      } catch {
        result = null;
      }
      result ??= fromOpenType(qpc, baseCount);
    }
    cache.set(qpc, result);
    return result;
  };
}

/** Replace zero advances (missing glyphs, ligature-merged clusters) with the mean positive advance. */
function normalizeAdvances(advances: readonly number[]): number[] | null {
  const positive = advances.filter((advance) => advance > 0);
  if (positive.length === 0) {
    return null;
  }
  const mean = positive.reduce((sum, advance) => sum + advance, 0) / positive.length;
  return advances.map((advance) => (advance > 0 ? advance : mean));
}
