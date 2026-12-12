import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { QvpEngine, type QvpPage } from "@quran.ws/engine";
import sharp from "sharp";
import {
  downloadFile,
  preprocessQuranSvg,
  resolveSvgDir,
  RIWAYAT_MUSHAFS,
  WORK_ROOT,
} from "./quranwsRiwayatMushafs";

const REPO_ROOT = join(import.meta.dir, "..");
const OUTPUT_DIR = join(REPO_ROOT, "assets", "mushaf_previews");
const PREVIEW_WORK_DIR = join(WORK_ROOT, "previews");
const WASM_PATH = join(
  REPO_ROOT,
  "node_modules",
  "@quran.ws",
  "engine",
  "web",
  "qvp_ffi.wasm",
);

const QVP_CONVERT_BIN = process.env.QVP_CONVERT_BIN ?? "qvp-convert";
const SURAH_AL_IKHLAS = 112;
const MUSHAF_BG_HEX = "#1A1816";
const MUSHAF_INK_HEX = "#EDE6D9";
const OUTPUT_HEIGHT_PX = 384; // 4x retina for h-24 (96px) preview in Matloo ResourcesDialog
const WEBP_QUALITY = 90;

function extractSingleSvgFromZip(zipPath: string, pageFile: string): Uint8Array {
  const listProc = Bun.spawnSync(["unzip", "-Z1", zipPath], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (listProc.exitCode !== 0) {
    throw new Error(
      `Failed listing ${zipPath}: ${new TextDecoder().decode(listProc.stderr)}`,
    );
  }

  const entries = new TextDecoder()
    .decode(listProc.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const match = entries.find(
    (entry) => entry === pageFile || entry.endsWith(`/${pageFile}`),
  );
  if (!match) {
    throw new Error(`${pageFile} not found inside ${zipPath}`);
  }

  const extractProc = Bun.spawnSync(["unzip", "-p", zipPath, match], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (extractProc.exitCode !== 0) {
    throw new Error(
      `Failed extracting ${match} from ${zipPath}: ${new TextDecoder().decode(extractProc.stderr)}`,
    );
  }
  return new Uint8Array(extractProc.stdout);
}

function convertSvgToQvp(svgPath: string, qvpPath: string): Uint8Array {
  // Raw quran-svg pages convert to corrupt .qvp; builder preprocessing rewrites them first.
  const preprocessedPath = qvpPath.replace(/\.qvp$/, ".preprocessed.svg");
  writeFileSync(
    preprocessedPath,
    preprocessQuranSvg(readFileSync(svgPath, "utf-8"), 604),
    "utf-8",
  );
  svgPath = preprocessedPath;
  const proc = Bun.spawnSync([QVP_CONVERT_BIN, "svg2qvp", svgPath, qvpPath], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `qvp-convert failed for ${svgPath}: ${new TextDecoder().decode(proc.stderr)}`,
    );
  }
  return new Uint8Array(readFileSync(qvpPath));
}

async function resolvePage604Svg(
  specId: string,
  svgZipUrl: string,
  svgZipSha256: string,
): Promise<string> {
  const extractedSvg = join(
    resolveSvgDir(join(WORK_ROOT, specId, "extracted")),
    "604.svg",
  );
  if (existsSync(extractedSvg)) {
    return extractedSvg;
  }

  const svgCacheDir = join(PREVIEW_WORK_DIR, specId);
  mkdirSync(svgCacheDir, { recursive: true });

  const zipPath = join(WORK_ROOT, `${specId}-svg.zip`);
  await downloadFile(svgZipUrl, zipPath, svgZipSha256);

  const svgBytes = extractSingleSvgFromZip(zipPath, "604.svg");
  const outSvgPath = join(svgCacheDir, "604.svg");
  writeFileSync(outSvgPath, svgBytes);
  return outSvgPath;
}

// QVP_DECORATION_* kinds (engine web/qvp.js DECORATION)
const DECO_AYAH_MARK = 0;
const DECO_SURAH_NAME = 1;
const DECO_BASMALAH = 2;
const CROP_PAD = 14;

function fmt(n: number): string {
  return String(Math.round(n * 100) / 100);
}

// Port of engine buildPaths() ops translation (Path2D -> SVG commands); buildPaths
// itself needs DOM Path2D, absent in Bun.
function at<T>(arr: ArrayLike<T>, i: number): T {
  return arr[i] as T;
}

function pathToSvgD(page: QvpPage, i: number): string {
  const t = page.table;
  const ops = page.ops;
  const pts = page.pts;
  let o = at(t, i * 8);
  const oe = o + at(t, i * 8 + 1);
  let k = at(t, i * 8 + 2);
  let d = "";
  for (; o < oe; o++) {
    switch (at(ops, o)) {
      case 0:
        d += `M${fmt(at(pts, k))} ${fmt(at(pts, k + 1))}`;
        k += 2;
        break;
      case 1:
        d += `L${fmt(at(pts, k))} ${fmt(at(pts, k + 1))}`;
        k += 2;
        break;
      case 2:
        d += `Q${fmt(at(pts, k))} ${fmt(at(pts, k + 1))} ${fmt(at(pts, k + 2))} ${fmt(at(pts, k + 3))}`;
        k += 4;
        break;
      case 3:
        d += `C${fmt(at(pts, k))} ${fmt(at(pts, k + 1))} ${fmt(at(pts, k + 2))} ${fmt(at(pts, k + 3))} ${fmt(at(pts, k + 4))} ${fmt(at(pts, k + 5))}`;
        k += 6;
        break;
      case 4:
        d += "Z";
        break;
    }
  }
  return d;
}

// cropSvg(words) excludes decorations (surah banner, basmalah are not word records)
// and clips ayah medallions outside the word bbox, leaving floating basmalah marks.
// Serialize exactly: surah-112 word paths + banner/basmalah/ayah-mark decorations.
async function renderAlIkhlasWebp(
  engine: QvpEngine,
  qvpBytes: Uint8Array,
  outWebpPath: string,
): Promise<void> {
  const page = engine.loadPage(qvpBytes);
  try {
    const verseWords = page.words.filter((w) => w.surah === SURAH_AL_IKHLAS);
    if (verseWords.length === 0) {
      throw new Error("Surah Al-Ikhlas (112) words not found on page 604");
    }

    const decos = page.decorations.filter(
      (d) =>
        d.surah === SURAH_AL_IKHLAS &&
        (d.decoration === DECO_SURAH_NAME ||
          d.decoration === DECO_BASMALAH ||
          d.decoration === DECO_AYAH_MARK),
    );
    if (!decos.some((d) => d.decoration === DECO_SURAH_NAME)) {
      throw new Error("Surah-name banner decoration for 112 not found on page 604");
    }
    if (!decos.some((d) => d.decoration === DECO_BASMALAH)) {
      throw new Error("Basmalah decoration for 112 not found on page 604");
    }

    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const grow = (r: { x0: number; y0: number; x1: number; y1: number }) => {
      x0 = Math.min(x0, r.x0);
      y0 = Math.min(y0, r.y0);
      x1 = Math.max(x1, r.x1);
      y1 = Math.max(y1, r.y1);
    };
    verseWords.forEach(grow);
    decos.forEach(grow);

    const parts: string[] = [];
    const emit = (firstPath: number, nPaths: number) => {
      for (let i = firstPath; i < firstPath + nPaths; i++) {
        const evenOdd = ((at(page.table, i * 8 + 4) >>> 24) & 1) === 1;
        parts.push(
          `<path d="${pathToSvgD(page, i)}" fill-rule="${evenOdd ? "evenodd" : "nonzero"}"/>`,
        );
      }
    };
    for (const w of verseWords) emit(w.firstPath, w.nPaths);
    for (const d of decos) emit(d.firstPath, d.nPaths);

    const vx = x0 - CROP_PAD;
    const vy = y0 - CROP_PAD;
    const vw = x1 - x0 + CROP_PAD * 2;
    const vh = y1 - y0 + CROP_PAD * 2;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(vx)} ${fmt(vy)} ${fmt(vw)} ${fmt(vh)}">` +
      `<rect x="${fmt(vx)}" y="${fmt(vy)}" width="${fmt(vw)}" height="${fmt(vh)}" fill="${MUSHAF_BG_HEX}"/>` +
      `<g fill="${MUSHAF_INK_HEX}">${parts.join("")}</g></svg>`;

    mkdirSync(OUTPUT_DIR, { recursive: true });
    await sharp(Buffer.from(svg, "utf8"))
      .resize({ height: OUTPUT_HEIGHT_PX })
      .webp({ quality: WEBP_QUALITY })
      .toFile(outWebpPath);
  } finally {
    page.free();
  }
}

async function main(): Promise<void> {
  if (!Bun.which(QVP_CONVERT_BIN)) {
    throw new Error(
      `Missing '${QVP_CONVERT_BIN}'. Install it with: cargo install qvp-convert`,
    );
  }
  if (!Bun.which("unzip")) {
    throw new Error("Missing 'unzip' binary.");
  }

  const wasmBytes = new Uint8Array(readFileSync(WASM_PATH));
  const engine = await QvpEngine.init(wasmBytes);

  try {
    for (const spec of RIWAYAT_MUSHAFS) {
      console.log(`[preview] Processing ${spec.id} (Surah Al-Ikhlas)...`);
      const svgPath = await resolvePage604Svg(
        spec.id,
        spec.svg_zip_url,
        spec.svg_zip_sha256,
      );

      const qvpDir = join(PREVIEW_WORK_DIR, spec.id);
      mkdirSync(qvpDir, { recursive: true });
      const qvpPath = join(qvpDir, "604.qvp");
      const qvpBytes = convertSvgToQvp(svgPath, qvpPath);

      const outWebpPath = join(OUTPUT_DIR, `${spec.id}.webp`);
      await renderAlIkhlasWebp(engine, qvpBytes, outWebpPath);
      console.log(`[preview] Generated assets/mushaf_previews/${spec.id}.webp`);
    }
  } finally {
    engine.free();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
