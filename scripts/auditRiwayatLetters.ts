import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  RIWAYAT_MUSHAFS,
  WORK_ROOT,
  downloadFile,
  ensureQuranTextData,
  loadWordsByAyah,
  preprocessQuranSvgWithWords,
  resolveSvgDir,
} from "./quranwsRiwayatMushafs";
import { baseLetterOffsets } from "./riwayatLetterLayer";
import {
  flattenedPathBounds,
  groupSubpathsIntoGlyphClusters,
  splitPathDataIntoSubpaths,
  type SplittableSubpath,
} from "./riwayatWordSegmentation";

interface RiwayahAudit {
  readonly id: string;
  readonly words: number;
  readonly exact: number;
  readonly joined: number;
  readonly split: number;
  readonly empty: number;
}

const WORD_RE = /<g class="word" data-word-key="([^"]+)">([\s\S]*?)<\/g>/g;
const PATH_RE = /<path\b[^>]*\bd="([^"]*)"[^>]*\/>/g;

function auditWordsSvg(segmentedSvg: string, qpcByWordKey: ReadonlyMap<string, string>, counts: {
  words: number;
  exact: number;
  joined: number;
  split: number;
  empty: number;
}): void {
  for (const match of segmentedSvg.matchAll(WORD_RE)) {
    const key = match[1]!;
    const qpc = qpcByWordKey.get(key);
    if (qpc === undefined) {
      continue;
    }
    const subpaths: SplittableSubpath[] = [...match[2]!.matchAll(PATH_RE)].flatMap((pathMatch) =>
      splitPathDataIntoSubpaths(pathMatch[1]!).map((d) => ({ d, ...flattenedPathBounds(d) })),
    );
    const clusters = groupSubpathsIntoGlyphClusters(subpaths);
    const baseCount = baseLetterOffsets(qpc).length;
    counts.words += 1;
    if (clusters.length === 0) {
      counts.empty += 1;
    } else if (clusters.length === baseCount) {
      counts.exact += 1;
    } else if (clusters.length < baseCount) {
      counts.joined += 1;
    } else {
      counts.split += 1;
    }
  }
}

async function main(): Promise<void> {
  mkdirSync(WORK_ROOT, { recursive: true });
  const quranTextDataDir = join(WORK_ROOT, "quran-text", "data", "mushaf");
  await ensureQuranTextData(quranTextDataDir);

  const only = process.argv[2];
  const report: RiwayahAudit[] = [];
  for (const spec of RIWAYAT_MUSHAFS) {
    if (only && spec.id !== only) continue;
    const zipPath = join(WORK_ROOT, `${spec.id}-svg.zip`);
    await downloadFile(spec.svg_zip_url, zipPath, spec.svg_zip_sha256);
    const extractDir = join(WORK_ROOT, `audit-${spec.id}`);
    rmSync(extractDir, { recursive: true, force: true });
    mkdirSync(extractDir, { recursive: true });
    const unzip = Bun.spawnSync(["unzip", "-q", "-o", zipPath, "-d", extractDir]);
    if (unzip.exitCode !== 0) {
      throw new Error(`unzip failed for ${spec.id}`);
    }
    const svgDir = resolveSvgDir(extractDir);
    const wordsByAyah = await loadWordsByAyah(spec, quranTextDataDir);
    const counts = { words: 0, exact: 0, joined: 0, split: 0, empty: 0 };
    const svgFiles = readdirSync(svgDir).filter((name) => /^\d{3}\.svg$/.test(name)).sort();
    for (const name of svgFiles) {
      if (!existsSync(join(svgDir, name))) {
        continue;
      }
      const pageNo = Number.parseInt(name.slice(0, 3), 10);
      const { svg, wordsJson } = preprocessQuranSvgWithWords(
        readFileSync(join(svgDir, name), "utf-8"),
        pageNo,
        wordsByAyah,
      );
      auditWordsSvg(svg, new Map(Object.entries(wordsJson).map(([key, entry]) => [key, entry.qpc])), counts);
    }
    const row = { id: spec.id, ...counts };
    report.push(row);
    console.log(
      `[audit] ${row.id}: words=${row.words} exact=${row.exact} joined=${row.joined} split=${row.split} empty=${row.empty}`,
    );
    rmSync(extractDir, { recursive: true, force: true });
  }

  const totals = report.reduce(
    (acc, row) => ({
      words: acc.words + row.words,
      exact: acc.exact + row.exact,
      joined: acc.joined + row.joined,
      split: acc.split + row.split,
      empty: acc.empty + row.empty,
    }),
    { words: 0, exact: 0, joined: 0, split: 0, empty: 0 },
  );
  console.log(
    `[audit] TOTAL: words=${totals.words} exact=${totals.exact} joined=${totals.joined} split=${totals.split} empty=${totals.empty}`,
  );
  writeFileSync(join(WORK_ROOT, "audit-riwayat-letters.json"), JSON.stringify({ riwayat: report, totals }, null, 2), "utf-8");
}

if (import.meta.main) {
  await main();
}
