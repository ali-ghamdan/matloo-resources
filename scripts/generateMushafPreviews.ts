import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { QvpEngine } from "@quran.ws/engine";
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

async function renderAlIkhlasWebp(
  engine: QvpEngine,
  qvpBytes: Uint8Array,
  outWebpPath: string,
): Promise<void> {
  const page = engine.loadPage(qvpBytes);
  try {
    page.setDefaultColor(MUSHAF_INK_HEX);
    page.theme({
      ink: MUSHAF_INK_HEX,
      ayahMark: MUSHAF_INK_HEX,
      numeral: MUSHAF_INK_HEX,
      headers: MUSHAF_INK_HEX,
    });
    // No page.buildPaths(): it needs DOM Path2D (absent in Bun); cropSvg is pure WASM.

    const ikhlasWordIndices = page.words
      .filter((w) => w.surah === SURAH_AL_IKHLAS)
      .map((w) => w.index);

    if (ikhlasWordIndices.length === 0) {
      throw new Error("Surah Al-Ikhlas (112) words not found on page 604");
    }

    const svg = page.cropSvg(ikhlasWordIndices, {
      pad: 14,
      keepAyahMarks: true,
      background: MUSHAF_BG_HEX,
    });

    if (!svg) {
      throw new Error("page.cropSvg returned null for Surah Al-Ikhlas");
    }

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
