import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createFontLetterAdvances } from "./riwayatFontMetrics";
import { baseLetterOffsets } from "./riwayatLetterLayer";

const FONT_PATH = join(import.meta.dir, "..", ".tmp-riwayat-build", "fonts", "warsh.ttf");

test("createFontLetterAdvances returns one positive advance per base letter", () => {
  if (!existsSync(FONT_PATH)) {
    return;
  }
  const advancesFor = createFontLetterAdvances(FONT_PATH);
  for (const qpc of ["بِسْمِ", "ٱلصَّلَوٰةَ", "صَلَاتِهِمْ", "وَضُحَاهَا", "ٱلْأَبْتَرُ"]) {
    const advances = advancesFor(qpc);
    expect(advances?.length).toBe(baseLetterOffsets(qpc).length);
    expect(advances?.every((advance) => advance > 0)).toBe(true);
  }
  expect(advancesFor("")).toBeNull();
});
