import {
  createHash,
} from "node:crypto";
import { cpus } from "node:os";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Mushaf } from "@quran.ws/text";
import { createFontLetterAdvances } from "./riwayatFontMetrics";
import {
  buildLettersSvg,
  buildWordsIndexJson,
  type LetterAdvancesProvider,
} from "./riwayatLetterLayer";
import {
  buildPageWordsJson,
  segmentFragmentSubpathsIntoWords,
  splitAyahWords,
  wordsByAyahFromMushaf,
  type PageWordEntry,
  type PageWordFragment,
} from "./riwayatWordSegmentation";

interface RiwayahMushafSpec {
  /** Matloo resource ID (ASCII alphanumeric, `_`, `-`, `.` only). */
  id: string;
  name_ar: string;
  description_ar: string;
  svg_zip_url: string;
  svg_zip_sha256: string;
  /** quran-text edition key (file under QURAN_TEXT_FILES). */
  text_key: string;
  upgrade_note?: string;
  metadata?: Record<string, unknown>;
}

interface ManifestFile {
  name: string;
  archive: boolean;
  url: string;
  sha256: string;
  size: number;
}

interface ManifestResource {
  id: string;
  type: string;
  name: string;
  description: string;
  version: number;
  upgrade_note?: string;
  metadata?: Record<string, unknown>;
  files: ManifestFile[];
}

interface ResourcesManifest {
  version: number;
  resources: ManifestResource[];
}

const QURAN_SVG_RELEASE_VERSION = "v1.1.1";
const QURAN_SVG_RELEASE_BASE = `https://github.com/quran-ws/quran-svg/releases/download/${QURAN_SVG_RELEASE_VERSION}`;

const RESOURCES_BASE_URL = (
  process.env.RESOURCES_BASE_URL ??
  "https://huggingface.co/datasets/ali-ghamdan/matloo-resources/resolve/main"
).replace(/\/+$/, "");

const EXPLICIT_RESOURCE_VERSION = process.env.RIWAYAT_VERSION ? Number(process.env.RIWAYAT_VERSION) : undefined;
const EXPLICIT_UPGRADE_NOTE = process.env.RIWAYAT_UPGRADE_NOTE?.trim() || undefined;
const QVP_CONVERT_BIN = process.env.QVP_CONVERT_BIN ?? "qvp-convert";
const ARCHIVE_MODE = (process.env.MUSHAF_ARCHIVE_MODE ?? "true").toLowerCase() !== "false";
const INCLUDE_WORDS_SIDECARS = (process.env.INCLUDE_WORDS_SIDECARS ?? "false").toLowerCase() === "true";

/**
 * quran-text editions for the riwayat built here, each with the SHA-256 of its
 * file at QURAN_TEXT_COMMIT in quran-ws/quran-text. The npm package only
 * bundles Hafs, so the editions are fetched (and cached in WORK_ROOT) from
 * raw.githubusercontent.com unless QURAN_TEXT_DATA_DIR points at a folder
 * that already holds them.
 */
const QURAN_TEXT_COMMIT = "c3b19838f0c46adc09be0b6a2c7db337052993a5";
export const QURAN_TEXT_FILES: Readonly<Record<string, string>> = {
  warsh: "4304dfe9b74b618067ac11c19bc78fd2520c975a1e920d1c9611a5055f2bccd7",
  qalun: "e80d4523823332777bb7562127a5e526384c2d1d1623d5fb54153cd1184f48f1",
  shubah: "f5fc82afaf1e478f4df6d2f2f94a9a00ef9927a525bb765491700b590ddac460",
  duri: "4b70645b22d8ef275eacde7587370400fce8312f4ff54074f2d5b58311e9afcb",
};

/** KFGQPC layout fonts (ali-ghamdan/quran-data-resources, master) per quran-text edition. */
const LAYOUT_FONT_BASE_URL =
  "https://raw.githubusercontent.com/ali-ghamdan/quran-data-resources/master/fonts/layouts";
const LAYOUT_FONT_FILES: Readonly<Record<string, { readonly file: string; readonly sha256: string }>> = {
  warsh: { file: "warsh.ttf", sha256: "b436fb89e1d26f827cd6a3c4d632fb68a49cc954c4ac90699a9502da25555230" },
  qalun: { file: "qalon.ttf", sha256: "67b5c938383b6382f3cc10d01829db5a87aed05f56bd0216521b8654ab318f9a" },
  shubah: { file: "shobah.ttf", sha256: "d6c9029258dfd5a981f3d7bf64764f524508c1f6142448b82b6f5011088e05c4" },
  duri: { file: "doori.ttf", sha256: "5ff180fbd908b93428b33f6a882c0f5a84f7c1a70f51dc35120aa5829d24ca19" },
  susi: { file: "sosi.ttf", sha256: "f5f212c35791bd54bb9026f9411a8343c80f08dd351f3cd530b7ccf411ec0795" },
};

const REPO_ROOT = join(import.meta.dir, "..");
const RESOURCES_ROOT = join(REPO_ROOT, "resources");
const OUTPUT_ROOT = join(RESOURCES_ROOT, "mushaf");
const MANIFEST_PATH = join(RESOURCES_ROOT, "manifest.json");
export const WORK_ROOT = join(REPO_ROOT, ".tmp-riwayat-build");

export const RIWAYAT_MUSHAFS: readonly RiwayahMushafSpec[] = [
  {
    id: "warsh_madani",
    text_key: "warsh",
    name_ar: "ورش عن نافع",
    description_ar: "مصحف مجمع الملك فهد لطباعة المصحف الشريف — رواية ورش عن نافع من طريق الأزرق",
    svg_zip_url: `${QURAN_SVG_RELEASE_BASE}/warsh-kfqc-svg.zip`,
    svg_zip_sha256: "bee1286ad1993e7c9feb835c2ab3018454bcb5915c48ec19f6073f70921280f2",
  },
  {
    id: "qalon_madani",
    text_key: "qalun",
    name_ar: "قالون عن نافع",
    description_ar: "مصحف مجمع الملك فهد لطباعة المصحف الشريف — رواية قالون عن نافع",
    svg_zip_url: `${QURAN_SVG_RELEASE_BASE}/qalon-kfqc-svg.zip`,
    svg_zip_sha256: "4f6b42a9247048addeeca498bf69c789a730dc503fc372324b1114f03e0d7b3b",
  },
  {
    id: "shubah_madani",
    text_key: "shubah",
    name_ar: "شعبة عن عاصم",
    description_ar: "مصحف مجمع الملك فهد لطباعة المصحف الشريف — رواية شعبة عن عاصم",
    svg_zip_url: `${QURAN_SVG_RELEASE_BASE}/shubah-kfqc-svg.zip`,
    svg_zip_sha256: "1b37e01d3b3e605aec3c253ec3122970255ed5c05c3e9f6158811e63378e37ed",
  },
  {
    id: "douri_madani",
    text_key: "duri",
    name_ar: "الدوري عن أبي عمرو",
    description_ar: "مصحف مجمع الملك فهد لطباعة المصحف الشريف — رواية الدوري عن أبي عمرو",
    svg_zip_url: `${QURAN_SVG_RELEASE_BASE}/douri-kfqc-svg.zip`,
    svg_zip_sha256: "1460746a114a4f797a67ad8aa34e95680b0b025e1c5bad0113a100396764c945",
  },
];

function computeFileSha256(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function runCommand(cmd: string[], cwd?: string): void {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`Command failed (${proc.exitCode}): ${cmd.join(" ")}`);
  }
}

function assertPrerequisites(): void {
  if (!Bun.which(QVP_CONVERT_BIN)) {
    throw new Error(
      `Missing '${QVP_CONVERT_BIN}'. Install it with: cargo install qvp-convert`,
    );
  }
  if (!Bun.which("unzip")) {
    throw new Error("Missing 'unzip' binary.");
  }
  if (ARCHIVE_MODE && !Bun.which("zip")) {
    throw new Error("Missing 'zip' binary.");
  }
}

async function runCommandAsync(cmd: string[], cwd?: string): Promise<void> {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: "ignore",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderrText = await new Response(proc.stderr).text();
    throw new Error(
      `Command failed (${exitCode}): ${cmd.join(" ")}\n${stderrText.trim()}`,
    );
  }
}

export async function downloadFile(url: string, destPath: string, expectedSha256?: string): Promise<void> {
  if (existsSync(destPath) && expectedSha256) {
    const existingHash = computeFileSha256(destPath);
    if (existingHash.toLowerCase() === expectedSha256.toLowerCase()) {
      console.log(`[cache] Reusing verified ${destPath}`);
      return;
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed downloading ${url}: HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  writeFileSync(destPath, bytes);

  if (expectedSha256) {
    const actual = computeFileSha256(destPath);
    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      rmSync(destPath, { force: true });
      throw new Error(
        `SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`,
      );
    }
  }
}

export function resolveSvgDir(extractedDir: string): string {
  const directSvg = join(extractedDir, "svg");
  if (existsSync(directSvg)) {
    return directSvg;
  }
  return extractedDir;
}

interface Pt {
  x: number;
  y: number;
}

interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const AFFINE_IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function composeAffine(outer: Affine, inner: Affine): Affine {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

function applyAffine(m: Affine, x: number, y: number): Pt {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

function parseTransformList(value: string): Affine {
  let result = AFFINE_IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) {
    const cmd = match[1];
    const nums = (match[2] ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
    let m: Affine = AFFINE_IDENTITY;
    if (cmd === "matrix" && nums.length >= 6) {
      m = { a: nums[0] ?? 1, b: nums[1] ?? 0, c: nums[2] ?? 0, d: nums[3] ?? 1, e: nums[4] ?? 0, f: nums[5] ?? 0 };
    } else if (cmd === "translate") {
      m = { a: 1, b: 0, c: 0, d: 1, e: nums[0] ?? 0, f: nums[1] ?? 0 };
    } else if (cmd === "scale") {
      m = { a: nums[0] ?? 1, b: 0, c: 0, d: nums[1] ?? nums[0] ?? 1, e: 0, f: 0 };
    } else if (cmd === "rotate") {
      const rad = (((nums[0] ?? 0) * Math.PI) / 180);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot: Affine = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
      const cx = nums[1] ?? 0;
      const cy = nums[2] ?? 0;
      m = composeAffine(
        { a: 1, b: 0, c: 0, d: 1, e: cx, f: cy },
        composeAffine(rot, { a: 1, b: 0, c: 0, d: 1, e: -cx, f: -cy }),
      );
    } else if (cmd === "skewX") {
      m = { a: 1, b: 0, c: Math.tan((((nums[0] ?? 0) * Math.PI) / 180)), d: 1, e: 0, f: 0 };
    } else if (cmd === "skewY") {
      m = { a: 1, b: Math.tan((((nums[0] ?? 0) * Math.PI) / 180)), c: 0, d: 1, e: 0, f: 0 };
    }
    result = composeAffine(result, m);
  }
  return result;
}

function fmtNum(n: number): string {
  const r = Math.round(n * 10000) / 10000;
  return String(Object.is(r, -0) ? 0 : r);
}

interface FlatSubpath {
  pageSegments: string;
  viewPoints: Pt[];
  viewEndpoints: Pt[];
}

function flattenPathData(d: string, viewTf: Affine, pageTf: Affine): FlatSubpath[] {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
  const subs: FlatSubpath[] = [];
  let segments = "";
  let viewPoints: Pt[] = [];
  let viewEndpoints: Pt[] = [];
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
    const t = tokens[i];
    i += 1;
    const v = t === undefined ? NaN : Number(t);
    if (Number.isNaN(v)) {
      throw new Error(`Invalid path data token at ${i - 1}: ${t ?? "<eof>"}`);
    }
    return v;
  };
  const flush = (): void => {
    if (segments) {
      subs.push({ pageSegments: segments, viewPoints, viewEndpoints });
    }
    segments = "";
    viewPoints = [];
    viewEndpoints = [];
  };
  const emit = (letter: string, ptsLocal: Pt[]): void => {
    const pagePts = ptsLocal.map((p) => applyAffine(pageTf, p.x, p.y));
    const viewPts = ptsLocal.map((p) => applyAffine(viewTf, p.x, p.y));
    segments += letter + pagePts.map((p) => `${fmtNum(p.x)} ${fmtNum(p.y)}`).join(" ");
    viewPoints.push(...viewPts);
    const last = viewPts[viewPts.length - 1];
    if (last) {
      viewEndpoints.push(last);
    }
  };

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === undefined) {
      break;
    }
    if (/^[A-Za-z]$/.test(tok)) {
      cmd = tok;
      i += 1;
      if (cmd === "Z" || cmd === "z") {
        if (segments) {
          segments += "Z";
        }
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
    if (up === "M") {
      let x = num();
      let y = num();
      if (rel) {
        x += cx;
        y += cy;
      }
      flush();
      cx = x;
      cy = y;
      sx = x;
      sy = y;
      emit("M", [{ x, y }]);
      cmd = rel ? "l" : "L";
      prevCubic = false;
      prevQuad = false;
    } else if (up === "L") {
      let x = num();
      let y = num();
      if (rel) {
        x += cx;
        y += cy;
      }
      emit("L", [{ x, y }]);
      cx = x;
      cy = y;
      prevCubic = false;
      prevQuad = false;
    } else if (up === "H") {
      let x = num();
      if (rel) {
        x += cx;
      }
      emit("L", [{ x, y: cy }]);
      cx = x;
      prevCubic = false;
      prevQuad = false;
    } else if (up === "V") {
      let y = num();
      if (rel) {
        y += cy;
      }
      emit("L", [{ x: cx, y }]);
      cy = y;
      prevCubic = false;
      prevQuad = false;
    } else if (up === "C") {
      let x1 = num();
      let y1 = num();
      let x2 = num();
      let y2 = num();
      let x = num();
      let y = num();
      if (rel) {
        x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy;
      }
      emit("C", [{ x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }]);
      pcx = x2;
      pcy = y2;
      prevCubic = true;
      prevQuad = false;
      cx = x;
      cy = y;
    } else if (up === "S") {
      let x2 = num();
      let y2 = num();
      let x = num();
      let y = num();
      if (rel) {
        x2 += cx; y2 += cy; x += cx; y += cy;
      }
      const x1 = prevCubic ? 2 * cx - pcx : cx;
      const y1 = prevCubic ? 2 * cy - pcy : cy;
      emit("C", [{ x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }]);
      pcx = x2;
      pcy = y2;
      prevCubic = true;
      prevQuad = false;
      cx = x;
      cy = y;
    } else if (up === "Q") {
      let x1 = num();
      let y1 = num();
      let x = num();
      let y = num();
      if (rel) {
        x1 += cx; y1 += cy; x += cx; y += cy;
      }
      emit("Q", [{ x: x1, y: y1 }, { x, y }]);
      pqx = x1;
      pqy = y1;
      prevQuad = true;
      prevCubic = false;
      cx = x;
      cy = y;
    } else if (up === "T") {
      let x = num();
      let y = num();
      if (rel) {
        x += cx;
        y += cy;
      }
      const x1 = prevQuad ? 2 * cx - pqx : cx;
      const y1 = prevQuad ? 2 * cy - pqy : cy;
      emit("Q", [{ x: x1, y: y1 }, { x, y }]);
      pqx = x1;
      pqy = y1;
      prevQuad = true;
      prevCubic = false;
      cx = x;
      cy = y;
    } else if (up === "A") {
      const rx = num();
      const ry = num();
      const rot = num();
      const large = num();
      const sweep = num();
      let x = num();
      let y = num();
      if (rel) {
        x += cx;
        y += cy;
      }
      const pageEnd = applyAffine(pageTf, x, y);
      const viewEnd = applyAffine(viewTf, x, y);
      segments += `A${fmtNum(rx)} ${fmtNum(ry)} ${fmtNum(rot)} ${fmtNum(large)} ${fmtNum(sweep)} ${fmtNum(pageEnd.x)} ${fmtNum(pageEnd.y)}`;
      viewPoints.push(viewEnd);
      viewEndpoints.push(viewEnd);
      prevCubic = false;
      prevQuad = false;
      cx = x;
      cy = y;
    } else {
      i += 1;
    }
  }
  flush();
  return subs;
}

function getAttr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m?.[1];
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function bboxOfPoints(points: Pt[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  return { minX, minY, maxX, maxY };
}

function bboxDist(x: number, y: number, b: BBox): number {
  const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
  const dy = y < b.minY ? b.minY - y : y > b.maxY ? y - b.maxY : 0;
  return Math.hypot(dx, dy);
}

function pointInRings(x: number, y: number, rings: Pt[][]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const p1 = ring[i];
      const p2 = ring[(i + 1) % ring.length];
      if (!p1 || !p2 || p1.y === p2.y) {
        continue;
      }
      if ((p1.y > y) !== (p2.y > y)) {
        const xInt = p1.x + ((y - p1.y) / (p2.y - p1.y)) * (p2.x - p1.x);
        if (x < xInt) {
          inside = !inside;
        }
      }
    }
  }
  return inside;
}

interface AyahPolygon {
  surah: number;
  ayah: number;
  rings: Pt[][];
  bbox: BBox;
  order: number;
}

interface ExtractedMark {
  xml: string;
  center: Pt | null;
}

interface SvgParts {
  viewBox: [number, number, number, number];
  nsDecls: string;
  polygons: AyahPolygon[];
  contentPaths: { d: string; tf: Affine }[];
  marks: ExtractedMark[];
  marksOuterTransform: string;
  marksOuterTf: Affine;
}

function extractSvgParts(svg: string): SvgParts {
  const vbMatch = /viewBox="([^"]+)"/.exec(svg);
  const vbNums = (vbMatch?.[1] ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
  if (vbNums.length !== 4 || vbNums.some((n) => Number.isNaN(n))) {
    throw new Error("Missing or invalid viewBox in source SVG");
  }
  const viewBox: [number, number, number, number] = [vbNums[0] ?? 0, vbNums[1] ?? 0, vbNums[2] ?? 0, vbNums[3] ?? 0];
  const rootTagMatch = /<svg\b((?:[^>"']|"[^"]*")*)>/.exec(svg);
  const nsDecls = [...(rootTagMatch?.[1] ?? "").matchAll(/xmlns:[A-Za-z_][\w.-]*="[^"]*"/g)]
    .map((m) => m[0])
    .join(" ");

  const polygons: AyahPolygon[] = [];
  const contentPaths: { d: string; tf: Affine }[] = [];
  const rawMarks: { xml: string; tf: Affine }[] = [];
  let marksOuterTransform = "";
  let marksOuterTf: Affine = AFFINE_IDENTITY;
  let foundMarkers = false;

  interface StackEntry {
    tag: string;
    tf: Affine;
    transformRaw: string;
    id?: string;
  }
  const stack: StackEntry[] = [];
  let markStart = -1;
  let markDepth = 0;
  let markOuterTf: Affine = AFFINE_IDENTITY;

  const tagRe = /<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svg)) !== null) {
    const closing = m[1] === "/";
    const tag = (m[2] ?? "").split(":").pop() ?? "";
    const attrs = m[3] ?? "";
    if (closing) {
      if (tag === "g" && markStart >= 0) {
        markDepth -= 1;
        if (markDepth === 0) {
          rawMarks.push({ xml: svg.slice(markStart, tagRe.lastIndex), tf: markOuterTf });
          markStart = -1;
        }
      }
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]?.tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const selfClosing = /\/\s*$/.test(attrs);
    const parentTf = stack.length > 0 ? (stack[stack.length - 1]?.tf ?? AFFINE_IDENTITY) : AFFINE_IDENTITY;
    const tfRaw = getAttr(attrs, "transform") ?? "";
    const tf = tfRaw ? composeAffine(parentTf, parseTransformList(tfRaw)) : parentTf;
    const id = getAttr(attrs, "id");

    if (!foundMarkers && id === "ayah_markers") {
      foundMarkers = true;
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const entry = stack[i];
        if (entry?.transformRaw) {
          marksOuterTransform = entry.transformRaw;
          marksOuterTf = entry.tf;
          break;
        }
      }
    }

    if (tag === "path") {
      const cls = getAttr(attrs, "class") ?? "";
      const d = getAttr(attrs, "d");
      if (cls === "ayahPolygon") {
        const surah = Number(getAttr(attrs, "surah"));
        const ayah = Number(getAttr(attrs, "ayah"));
        if (d && Number.isFinite(surah) && Number.isFinite(ayah)) {
          const rings = flattenPathData(d, tf, tf).map((s) => s.viewEndpoints);
          polygons.push({
            surah,
            ayah,
            rings,
            bbox: bboxOfPoints(rings.flat()),
            order: polygons.length,
          });
        }
      } else if (d && stack.some((s) => s.id === "content")) {
        contentPaths.push({ d, tf });
      }
    }

    if (tag === "g" && !selfClosing) {
      if ((getAttr(attrs, "class") ?? "") === "ayah-mark" && markStart < 0) {
        markStart = m.index;
        markDepth = 1;
        markOuterTf = parentTf;
      } else if (markStart >= 0) {
        markDepth += 1;
      }
      stack.push({ tag, tf, transformRaw: tfRaw, id });
    }
  }

  const marks: ExtractedMark[] = rawMarks.map((mark) => {
    const tm = /transform="[^"]*?translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*\)/.exec(mark.xml);
    const center = tm ? applyAffine(mark.tf, Number(tm[1]), Number(tm[2])) : null;
    return { xml: mark.xml, center };
  });

  return { viewBox, nsDecls, polygons, contentPaths, marks, marksOuterTransform, marksOuterTf };
}

function shoelaceArea(points: Pt[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    if (!p || !q) {
      continue;
    }
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) / 2;
}

export interface PreprocessQuranSvgOptions {
  readonly wordsByAyah?: ReadonlyMap<string, readonly PageWordEntry[]>;
}

interface PreprocessedPage {
  svg: string;
  pageWordFragments: PageWordFragment[];
}

/**
 * Split `wordCount` words across fragments proportionally to their subpath
 * counts. Every fragment gets at least one word when there are enough words.
 */
function allocateWordCounts(subCounts: readonly number[], wordCount: number): number[] {
  const n = subCounts.length;
  const counts = new Array<number>(n).fill(0);
  if (n === 0 || wordCount <= 0) {
    return counts;
  }
  if (wordCount < n) {
    for (let i = 0; i < wordCount; i += 1) {
      counts[i] = 1;
    }
    return counts;
  }
  counts.fill(1);
  const remaining = wordCount - n;
  if (remaining === 0) {
    return counts;
  }
  const total = subCounts.reduce((sum, count) => sum + count, 0);
  const shares = subCounts.map((count) => (total > 0 ? (count / total) * remaining : remaining / n));
  const floors = shares.map((share) => Math.floor(share));
  let used = 0;
  floors.forEach((floor, index) => {
    counts[index] = (counts[index] ?? 0) + floor;
    used += floor;
  });
  const order = shares
    .map((share, index) => ({ fraction: share - Math.floor(share), index }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < remaining - used; i += 1) {
    const index = order[i % n]!.index;
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts;
}

function preprocessQuranSvgPage(
  svgContent: string,
  pageNo: number,
  options?: PreprocessQuranSvgOptions,
): PreprocessedPage {
  const parts = extractSvgParts(svgContent);
  const [vx, vy, vw, vh] = parts.viewBox;
  const pageShift: Affine = { a: 1, b: 0, c: 0, d: 1, e: -vx, f: -vy };

  interface SubInfo {
    flat: FlatSubpath;
    bbox: BBox;
    cx: number;
    cy: number;
    area: number;
    link: number;
    surah: number;
    ayah: number;
    decoration: boolean;
    line: number;
  }
  const subs: SubInfo[] = [];
  for (const cp of parts.contentPaths) {
    const pageTf = composeAffine(pageShift, cp.tf);
    for (const sp of flattenPathData(cp.d, cp.tf, pageTf)) {
      const bbox = bboxOfPoints(sp.viewPoints);
      subs.push({
        flat: sp,
        bbox,
        cx: (bbox.minX + bbox.maxX) / 2,
        cy: (bbox.minY + bbox.maxY) / 2,
        area: shoelaceArea(sp.viewEndpoints),
        link: -1,
        surah: 0,
        ayah: 0,
        decoration: true,
        line: -1,
      });
    }
  }

  // Hole linking: inner contours inherit assignment from smallest containing outer.
  for (let i = 0; i < subs.length; i += 1) {
    const inner = subs[i];
    if (!inner) {
      continue;
    }
    let best = -1;
    let bestArea = Infinity;
    for (let j = 0; j < subs.length; j += 1) {
      if (j === i) {
        continue;
      }
      const outer = subs[j];
      if (!outer || outer.area <= inner.area || outer.area >= bestArea) {
        continue;
      }
      const b = outer.bbox;
      const s = inner.bbox;
      if (
        s.minX >= b.minX - 0.5 && s.maxX <= b.maxX + 0.5 &&
        s.minY >= b.minY - 0.5 && s.maxY <= b.maxY + 0.5 &&
        pointInRings(inner.cx, inner.cy, [outer.flat.viewEndpoints])
      ) {
        best = j;
        bestArea = outer.area;
      }
    }
    inner.link = best;
  }

  // Precompute per-ring bounding boxes for accurate line-level matching.
  const polyRingBoxes = parts.polygons.map((poly) =>
    poly.rings.map((ring) => bboxOfPoints(ring)),
  );

  // Assign outer subpaths by polygon containment, then tight per-ring proximity
  // (prevents stealing diacritics from Surah headers or Basmalah rows).
  const assignOuter = (sub: SubInfo): void => {
    for (const poly of parts.polygons) {
      if (pointInRings(sub.cx, sub.cy, poly.rings)) {
        sub.surah = poly.surah;
        sub.ayah = poly.ayah;
        sub.decoration = false;
        return;
      }
    }
    let nearest: AyahPolygon | null = null;
    let nearestDist = Infinity;
    for (let pIdx = 0; pIdx < parts.polygons.length; pIdx += 1) {
      const poly = parts.polygons[pIdx]!;
      const rBoxes = polyRingBoxes[pIdx]!;
      for (const rb of rBoxes) {
        const dy = sub.cy < rb.minY ? rb.minY - sub.cy : sub.cy > rb.maxY ? sub.cy - rb.maxY : 0;
        const dx = sub.cx < rb.minX ? rb.minX - sub.cx : sub.cx > rb.maxX ? sub.cx - rb.maxX : 0;
        if (dy > 4 || dx > 6) {
          continue;
        }
        const dist = Math.hypot(dx, dy);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearest = poly;
        }
      }
    }
    if (nearest) {
      sub.surah = nearest.surah;
      sub.ayah = nearest.ayah;
      sub.decoration = false;
    }
  };
  const resolveAssign = (idx: number, seen: Set<number>): void => {
    const sub = subs[idx];
    if (!sub || seen.has(idx)) {
      return;
    }
    seen.add(idx);
    assignOuter(sub);
    if (sub.decoration && sub.link >= 0) {
      resolveAssign(sub.link, seen);
      const outer = subs[sub.link];
      if (outer && !outer.decoration) {
        sub.surah = outer.surah;
        sub.ayah = outer.ayah;
        sub.decoration = false;
      }
    }
  };
  for (let i = 0; i < subs.length; i += 1) {
    resolveAssign(i, new Set());
  }

  const polyOrderByKey = new Map<string, number>();
  for (const poly of parts.polygons) {
    const key = `${poly.surah}:${poly.ayah}`;
    if (!polyOrderByKey.has(key)) {
      polyOrderByKey.set(key, poly.order);
    }
  }

  // Line assignment: polygon vertex-y bands define text lines; fallback to cy clustering.
  const ayahSubs = subs.filter((s) => !s.decoration);
  const boundarySet = new Set<number>();
  for (const poly of parts.polygons) {
    for (const ring of poly.rings) {
      for (const p of ring) {
        boundarySet.add(Math.round(p.y * 1000) / 1000);
      }
    }
  }
  const boundaries = [...boundarySet].sort((a, b) => a - b);
  if (boundaries.length >= 2) {
    const bandOf = (cy: number): number => {
      if (cy < (boundaries[0] ?? 0)) {
        return 0;
      }
      for (let idx = 0; idx < boundaries.length - 1; idx += 1) {
        const lo = boundaries[idx] ?? 0;
        const hi = boundaries[idx + 1] ?? lo;
        if (cy >= lo && (cy < hi || idx === boundaries.length - 2)) {
          return idx;
        }
      }
      return boundaries.length - 2;
    };
    const presentBands = [...new Set(ayahSubs.map((s) => bandOf(s.cy)))].sort((a, b) => a - b);
    const lineByBand = new Map<number, number>();
    presentBands.forEach((band, idx) => lineByBand.set(band, idx + 1));
    for (const s of ayahSubs) {
      s.line = lineByBand.get(bandOf(s.cy)) ?? 1;
    }
  } else {
    const nonTiny = ayahSubs.filter((s) => s.bbox.maxX - s.bbox.minX >= 3 || s.bbox.maxY - s.bbox.minY >= 3);
    const lineCenters: number[] = [];
    if (nonTiny.length > 0) {
      const sorted = [...nonTiny].sort((a, b) => a.cy - b.cy);
      let group: SubInfo[] = [];
      let meanY = 0;
      const pushGroup = (): void => {
        if (group.length > 0) {
          lineCenters.push(group.reduce((acc, s) => acc + s.cy, 0) / group.length);
        }
        group = [];
      };
      for (const s of sorted) {
        if (group.length === 0) {
          group = [s];
          meanY = s.cy;
          continue;
        }
        if (s.cy - meanY > 16) {
          pushGroup();
          group = [s];
          meanY = s.cy;
        } else {
          group.push(s);
          meanY = group.reduce((acc, x) => acc + x.cy, 0) / group.length;
        }
      }
      pushGroup();
    } else if (ayahSubs.length > 0) {
      lineCenters.push(ayahSubs.reduce((acc, s) => acc + s.cy, 0) / ayahSubs.length);
    }
    for (const s of ayahSubs) {
      let bestLine = 0;
      let bestDist = Infinity;
      lineCenters.forEach((center, idx) => {
        const dist = Math.abs(s.cy - center);
        if (dist < bestDist) {
          bestDist = dist;
          bestLine = idx;
        }
      });
      s.line = bestLine + 1;
    }
  }

  // Match each ayah-mark to the last ring (end line) of its ayah polygon.
  const usedPolys = new Set<number>();
  const markKeyByIndex: (string | null)[] = parts.marks.map(() => null);

  // Pass 1: exact containment inside the ayah's last ring.
  parts.marks.forEach((mark, markIdx) => {
    if (!mark.center) {
      return;
    }
    let best: AyahPolygon | null = null;
    let bestCenterDist = Infinity;
    for (let pIdx = 0; pIdx < parts.polygons.length; pIdx += 1) {
      const poly = parts.polygons[pIdx]!;
      if (usedPolys.has(poly.order)) {
        continue;
      }
      const lastRing = poly.rings[poly.rings.length - 1];
      if (!lastRing || !pointInRings(mark.center.x, mark.center.y, [lastRing])) {
        continue;
      }
      const rb = polyRingBoxes[pIdx]![poly.rings.length - 1]!;
      const cd = Math.hypot(
        mark.center.x - (rb.minX + rb.maxX) / 2,
        mark.center.y - (rb.minY + rb.maxY) / 2,
      );
      if (cd < bestCenterDist) {
        bestCenterDist = cd;
        best = poly;
      }
    }
    if (best) {
      usedPolys.add(best.order);
      markKeyByIndex[markIdx] = `${best.surah}:${best.ayah}`;
    }
  });

  // Pass 2: nearest unused last-ring bbox for any remaining edge marks.
  parts.marks.forEach((mark, markIdx) => {
    if (!mark.center || markKeyByIndex[markIdx] !== null) {
      return;
    }
    let best: AyahPolygon | null = null;
    let bestDist = Infinity;
    for (let pIdx = 0; pIdx < parts.polygons.length; pIdx += 1) {
      const poly = parts.polygons[pIdx]!;
      if (usedPolys.has(poly.order)) {
        continue;
      }
      const lastBox = polyRingBoxes[pIdx]![poly.rings.length - 1] ?? poly.bbox;
      const dist = bboxDist(mark.center.x, mark.center.y, lastBox);
      if (dist < bestDist) {
        bestDist = dist;
        best = poly;
      }
    }
    if (best) {
      usedPolys.add(best.order);
      markKeyByIndex[markIdx] = `${best.surah}:${best.ayah}`;
    }
  });
  const markIdByKey = new Map<string, string>();
  markKeyByIndex.forEach((key, idx) => {
    if (key) {
      markIdByKey.set(key, `mark-${key.replace(":", "-")}`);
    }
  });

  const out: string[] = [];
  const pageWordFragments: PageWordFragment[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg"${parts.nsDecls ? ` ${parts.nsDecls}` : ""} version="1.1" viewBox="0 0 ${fmtNum(vw ?? 0)} ${fmtNum(vh ?? 0)}" data-page="${pageNo}">`);

  // Decorations: non-ayah subpaths (surah headers / Bismillah ornaments).
  const decoSubs = subs.filter((s) => s.decoration);
  const fallback = ayahSubs.length === 0 && subs.length > 0;
  if (decoSubs.length > 0 && !fallback) {
    interface HeaderSlot {
      surah: number;
      topY: number;
      bottomY: number;
    }
    const headerSlots: HeaderSlot[] = [];
    for (let i = 0; i < parts.polygons.length; i += 1) {
      const poly = parts.polygons[i]!;
      if (poly.ayah !== 1) {
        continue;
      }
      const firstRingBox = polyRingBoxes[i]?.[0] ?? poly.bbox;
      const prevPoly = i > 0 ? parts.polygons[i - 1] : undefined;
      const topY = prevPoly ? prevPoly.bbox.maxY - 2 : vy - 20;
      headerSlots.push({
        surah: poly.surah,
        topY,
        bottomY: firstRingBox.minY + 2,
      });
    }

    const assignedDeco = new Set<SubInfo>();
    for (const slot of headerSlots) {
      const slotSubs = decoSubs.filter(
        (s) => !assignedDeco.has(s) && s.cy >= slot.topY && s.cy <= slot.bottomY,
      );
      if (slotSubs.length === 0) {
        continue;
      }
      for (const s of slotSubs) {
        assignedDeco.add(s);
      }
      if (slot.surah === 1 || slot.surah === 9) {
        const d = slotSubs.map((s) => s.flat.pageSegments).join("");
        out.push(`<g class="surah-name" data-sid="${slot.surah}"><path data-kind="header-ink" fill-rule="evenodd" d="${d}"/></g>`);
      } else {
        // Split header band vs basmalah band at the largest vertical gap above S:1.
        const sortedByY = [...slotSubs].sort((a, b) => a.cy - b.cy);
        let splitY = slot.bottomY - 36;
        let bestGap = 0;
        for (let k = 1; k < sortedByY.length; k += 1) {
          const prev = sortedByY[k - 1]!;
          const curr = sortedByY[k]!;
          const gap = curr.bbox.minY - prev.bbox.maxY;
          if (gap > bestGap && curr.cy > slot.bottomY - 52) {
            bestGap = gap;
            splitY = (prev.bbox.maxY + curr.bbox.minY) / 2;
          }
        }
        const nameSubs = slotSubs.filter((s) => s.cy <= splitY);
        const basmalahSubs = slotSubs.filter((s) => s.cy > splitY);
        if (nameSubs.length > 0) {
          const dName = nameSubs.map((s) => s.flat.pageSegments).join("");
          out.push(`<g class="surah-name" data-sid="${slot.surah}"><path data-kind="header-ink" fill-rule="evenodd" d="${dName}"/></g>`);
        }
        if (basmalahSubs.length > 0) {
          const dBasm = basmalahSubs.map((s) => s.flat.pageSegments).join("");
          out.push(`<g class="basmalah" data-sid="${slot.surah}"><path data-kind="body" fill-rule="evenodd" d="${dBasm}"/></g>`);
        }
      }
    }

    const remainingDeco = decoSubs.filter((s) => !assignedDeco.has(s));
    if (remainingDeco.length > 0) {
      const dRest = remainingDeco.map((s) => s.flat.pageSegments).join("");
      out.push(`<g class="surah-name"><path data-kind="ornament" fill-rule="evenodd" d="${dRest}"/></g>`);
    }
  }

  // Ayah marks, preserving source groups under page shift + source outer transform.
  if (parts.marks.length > 0) {
    const innerMarks = parts.marks.map((mark, idx) => {
      const key = markKeyByIndex[idx];
      if (!key) {
        return mark.xml;
      }
      const id = markIdByKey.get(key);
      return mark.xml.replace(/<g\b/, `<g id="${id}" data-ayah-key="${key}"`);
    }).join("");
    const shifted = parts.marksOuterTransform
      ? `<g transform="translate(${fmtNum(-(vx ?? 0))} ${fmtNum(-(vy ?? 0))})"><g transform="${parts.marksOuterTransform}">${innerMarks}</g></g>`
      : `<g transform="translate(${fmtNum(-(vx ?? 0))} ${fmtNum(-(vy ?? 0))})">${innerMarks}</g>`;
    out.push(shifted);
  }

  if (fallback) {
    const dAll = subs.map((s) => s.flat.pageSegments).join("");
    out.push(`<g class="line" data-line="1"><g class="ayah-fragment" data-ayah-key="0:0" data-fragment="1" data-ayah-fragments="1"><g class="word" data-word-key="0:0:1"><path data-kind="body" fill-rule="evenodd" d="${dAll}"/></g></g></g>`);
  } else {
    interface FragGroup {
      line: number;
      surah: number;
      ayah: number;
      subs: SubInfo[];
      order: number;
    }
    const groups = new Map<string, FragGroup>();
    for (const s of ayahSubs) {
      const key = `${s.line}|${s.surah}:${s.ayah}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          line: s.line,
          surah: s.surah,
          ayah: s.ayah,
          subs: [],
          order: polyOrderByKey.get(`${s.surah}:${s.ayah}`) ?? Number.MAX_SAFE_INTEGER,
        };
        groups.set(key, g);
      }
      g.subs.push(s);
    }
    const fragList = [...groups.values()].sort((a, b) =>
      a.line - b.line || a.order - b.order || a.surah - b.surah || a.ayah - b.ayah);
    const fragTotalByAyah = new Map<string, number>();
    for (const g of fragList) {
      const k = `${g.surah}:${g.ayah}`;
      fragTotalByAyah.set(k, (fragTotalByAyah.get(k) ?? 0) + 1);
    }
    const fragIndexByAyah = new Map<string, number>();
    const maxLineByAyah = new Map<string, number>();
    for (const g of fragList) {
      const k = `${g.surah}:${g.ayah}`;
      maxLineByAyah.set(k, Math.max(maxLineByAyah.get(k) ?? 0, g.line));
    }
    const linesPresent = [...new Set(fragList.map((g) => g.line))].sort((a, b) => a - b);

    interface FragmentWordPlan {
      readonly words: readonly PageWordEntry[];
      readonly start: number;
    }
    const fragmentWordPlans = new Map<FragGroup, FragmentWordPlan>();
    if (options?.wordsByAyah) {
      const fragsByAyah = new Map<string, FragGroup[]>();
      for (const g of fragList) {
        const k = `${g.surah}:${g.ayah}`;
        let list = fragsByAyah.get(k);
        if (!list) {
          list = [];
          fragsByAyah.set(k, list);
        }
        list.push(g);
      }
      for (const [k, frags] of fragsByAyah) {
        const words = options.wordsByAyah.get(k);
        if (!words || words.length === 0) {
          continue;
        }
        const counts = allocateWordCounts(frags.map((f) => f.subs.length), words.length);
        let start = 0;
        frags.forEach((f, index) => {
          const count = counts[index] ?? 0;
          fragmentWordPlans.set(f, { words: words.slice(start, start + count), start });
          start += count;
        });
      }
    }

    for (const lineNo of linesPresent) {
      out.push(`<g class="line" data-line="${lineNo}">`);
      for (const g of fragList.filter((f) => f.line === lineNo)) {
        const k = `${g.surah}:${g.ayah}`;
        const fragIdx = (fragIndexByAyah.get(k) ?? 0) + 1;
        fragIndexByAyah.set(k, fragIdx);
        const total = fragTotalByAyah.get(k) ?? 1;
        const markAttr = g.line === maxLineByAyah.get(k) && markIdByKey.has(k)
          ? ` data-ayah-mark="${markIdByKey.get(k)}"`
          : "";
        const plan = fragmentWordPlans.get(g);
        let wordGroups: string;
        if (plan && plan.words.length > 0) {
          const buckets = segmentFragmentSubpathsIntoWords(g.subs, plan.words.length);
          wordGroups = buckets.map((bucket, index) => {
            const wordIndex = plan.start + index + 1;
            const entry = plan.words[index] ?? plan.words[plan.words.length - 1]!;
            pageWordFragments.push({
              key: `${k}:${wordIndex}`,
              rasm_uthmani: entry.rasm_uthmani,
              rasm_imlai: entry.rasm_imlai,
              qpc: entry.qpc,
              rasm: entry.rasm,
              search: entry.search,
            });
            const dWord = bucket.map((s) => s.flat.pageSegments).join("");
            return `<g class="word" data-word-key="${k}:${wordIndex}"><path data-kind="body" fill-rule="evenodd" d="${dWord}"/></g>`;
          }).join("");
        } else {
          const dAll = g.subs.map((s) => s.flat.pageSegments).join("");
          wordGroups = `<g class="word" data-word-key="${g.surah}:${g.ayah}:1"><path data-kind="body" fill-rule="evenodd" d="${dAll}"/></g>`;
        }
        out.push(`<g class="ayah-fragment" data-ayah-key="${k}" data-fragment="${fragIdx}" data-ayah-fragments="${total}"${markAttr}>${wordGroups}</g>`);
      }
      out.push(`</g>`);
    }
  }

  out.push(`</svg>`);
  return { svg: out.join(""), pageWordFragments };
}

export function preprocessQuranSvg(
  svgContent: string,
  pageNo: number,
  options?: PreprocessQuranSvgOptions,
): string {
  return preprocessQuranSvgPage(svgContent, pageNo, options).svg;
}

export function preprocessQuranSvgWithWords(
  svgContent: string,
  pageNo: number,
  wordsByAyah: ReadonlyMap<string, readonly PageWordEntry[]>,
): { svg: string; wordsJson: Record<string, PageWordEntry> } {
  const { svg, pageWordFragments } = preprocessQuranSvgPage(svgContent, pageNo, { wordsByAyah });
  return { svg, wordsJson: buildPageWordsJson(pageWordFragments) };
}

async function assertQvpInfo(
  qvpPath: string,
  options?: { requireMoreWordsThanAyahs?: boolean },
): Promise<string> {
  const proc = Bun.spawn([QVP_CONVERT_BIN, "info", qvpPath], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [outText, errText, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const trimmed = outText.trim();
  if (exitCode !== 0) {
    throw new Error(
      `qvp-convert info failed (${exitCode}) for ${qvpPath}: ${errText.trim()} ${trimmed}`.trim(),
    );
  }
  const m = /lines=(\d+)\s+ayahs=(\d+)\s+words=(\d+)/.exec(trimmed);
  if (!m || Number(m[1]) < 1 || Number(m[2]) < 1 || Number(m[3]) < 1) {
    throw new Error(`qvp-convert info validation failed for ${qvpPath}: ${trimmed}`);
  }
  if (options?.requireMoreWordsThanAyahs && Number(m[3]) <= Number(m[2])) {
    throw new Error(
      `qvp-convert info validation failed for ${qvpPath}: expected words > ayahs, got ${trimmed}`,
    );
  }
  return trimmed;
}

async function convertSvgPagesToQvp(
  svgDir: string,
  preprocessedDir: string,
  qvpWorkDir: string,
  wordsByAyah?: ReadonlyMap<string, readonly PageWordEntry[]>,
  letterAdvances?: LetterAdvancesProvider,
): Promise<string[]> {
  const svgFiles = readdirSync(svgDir)
    .filter((name) => /^\d{3}\.svg$/.test(name))
    .sort();

  if (svgFiles.length === 0) {
    throw new Error(`No NNN.svg page files found in ${svgDir}`);
  }

  mkdirSync(preprocessedDir, { recursive: true });
  const wordsDir = join(qvpWorkDir, "words");
  const lettersDir = join(qvpWorkDir, "letters");
  const lettersWorkDir = join(qvpWorkDir, "letters-work");
  const indexWorkDir = join(qvpWorkDir, "letter-index");
  if (wordsByAyah) {
    mkdirSync(wordsDir, { recursive: true });
    mkdirSync(lettersDir, { recursive: true });
    mkdirSync(lettersWorkDir, { recursive: true });
  }
  for (const name of svgFiles) {
    const pageNo = Number.parseInt(name.slice(0, 3), 10);
    const svgContent = readFileSync(join(svgDir, name), "utf-8");
    if (wordsByAyah) {
      const { svg, wordsJson } = preprocessQuranSvgWithWords(svgContent, pageNo, wordsByAyah);
      writeFileSync(join(preprocessedDir, name), svg, "utf-8");
      writeFileSync(join(wordsDir, `${String(pageNo).padStart(3, "0")}.words.json`), JSON.stringify(wordsJson), "utf-8");
      writeFileSync(join(lettersWorkDir, name), svg, "utf-8");
    } else {
      writeFileSync(join(preprocessedDir, name), preprocessQuranSvg(svgContent, pageNo), "utf-8");
    }
  }
  if (wordsByAyah) {
    await buildLetterLayerFiles(wordsDir, lettersWorkDir, preprocessedDir, lettersDir, indexWorkDir, letterAdvances);
    rmSync(lettersWorkDir, { recursive: true, force: true });
  }

  const concurrency = Math.max(1, cpus().length);
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, svgFiles.length) }, async () => {
    while (cursor < svgFiles.length) {
      const index = cursor;
      cursor += 1;
      const svgName = svgFiles[index];
      if (!svgName) {
        continue;
      }
      const qvpName = svgName.replace(/\.svg$/, ".qvp");
      await runCommandAsync([
        QVP_CONVERT_BIN,
        "svg2qvp",
        join(preprocessedDir, svgName),
        join(qvpWorkDir, qvpName),
      ]);
    }
  });

  await Promise.all(workers);
  for (const sample of ["001.qvp", "103.qvp", "604.qvp"]) {
    const samplePath = join(qvpWorkDir, sample);
    if (existsSync(samplePath)) {
      await assertQvpInfo(samplePath, {
        requireMoreWordsThanAyahs:
          wordsByAyah !== undefined && (sample === "103.qvp" || sample === "604.qvp"),
      });
    }
  }
  return svgFiles.map((name) => name.replace(/\.svg$/, ".qvp"));
}

async function buildRiwayahMushaf(
  spec: RiwayahMushafSpec,
  svgZipPath: string,
  wordsByAyah?: ReadonlyMap<string, readonly PageWordEntry[]>,
  letterAdvances?: LetterAdvancesProvider,
): Promise<ManifestResource> {
  const specWorkDir = join(WORK_ROOT, spec.id);
  const extractDir = join(specWorkDir, "extracted");
  const qvpWorkDir = join(specWorkDir, "qvp");
  const targetDir = join(OUTPUT_ROOT, spec.id);

  rmSync(specWorkDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  mkdirSync(qvpWorkDir, { recursive: true });

  console.log(`[riwayah] Extracting ${spec.id}...`);
  runCommand(["unzip", "-q", "-o", svgZipPath, "-d", extractDir]);

  const svgDir = resolveSvgDir(extractDir);
  console.log(`[riwayah] Preprocessing and converting page SVGs to .qvp via ${QVP_CONVERT_BIN} svg2qvp...`);
  const qvpFiles = await convertSvgPagesToQvp(svgDir, join(specWorkDir, "preprocessed"), qvpWorkDir, wordsByAyah, letterAdvances);

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  const sidecarDirNames: readonly string[] = wordsByAyah
    ? ["words", "letters"]
    : INCLUDE_WORDS_SIDECARS
      ? ["words"]
      : [];
  const sidecarFiles: string[] = [];
  for (const dirName of sidecarDirNames) {
    const dir = join(qvpWorkDir, dirName);
    if (!existsSync(dir)) {
      continue;
    }
    for (const name of readdirSync(dir).sort()) {
      if (name.endsWith(".words.json") || name.endsWith(".qvl")) {
        sidecarFiles.push(join(dirName, name));
      }
    }
  }

  const baseMetadata: Record<string, unknown> = {
    riwayah: spec.text_key,
    pages: qvpFiles.length,
    has_tajweed_sidecars: Boolean(wordsByAyah),
    preview_url: `${RESOURCES_BASE_URL}/assets/mushaf_previews/${spec.id}.webp`,
    ...spec.metadata,
  };
  const upgradeNote = EXPLICIT_UPGRADE_NOTE ?? spec.upgrade_note;

  if (ARCHIVE_MODE) {
    const archiveName = `${spec.id}.zip`;
    const archivePath = join(targetDir, archiveName);
    console.log(
      `[riwayah] Packing ${qvpFiles.length} .qvp pages and ${sidecarFiles.length} sidecars into ${archiveName}...`,
    );
    runCommand(["zip", "-q", "-9", archivePath, ...qvpFiles, ...sidecarFiles], qvpWorkDir);

    const archiveSha256 = computeFileSha256(archivePath);
    const archiveSize = statSync(archivePath).size;

    return {
      id: spec.id,
      type: "mushaf",
      name: spec.name_ar,
      description: spec.description_ar,
      version: EXPLICIT_RESOURCE_VERSION ?? 1,
      ...(upgradeNote ? { upgrade_note: upgradeNote } : {}),
      metadata: baseMetadata,
      files: [
        {
          name: archiveName,
          archive: true,
          url: `${RESOURCES_BASE_URL}/resources/mushaf/${spec.id}/${archiveName}`,
          sha256: archiveSha256,
          size: archiveSize,
        },
      ],
    };
  }

  const manifestFiles: ManifestFile[] = [];
  const pushManifestFile = (relativePath: string, srcPath: string): void => {
    const sha256 = computeFileSha256(srcPath);
    const size = statSync(srcPath).size;
    const dest = join(targetDir, relativePath);
    mkdirSync(join(dest, ".."), { recursive: true });
    renameSync(srcPath, dest);
    manifestFiles.push({
      name: relativePath,
      archive: false,
      url: `${RESOURCES_BASE_URL}/resources/mushaf/${spec.id}/${relativePath}`,
      sha256,
      size,
    });
  };

  for (const fileName of qvpFiles) {
    pushManifestFile(fileName, join(qvpWorkDir, fileName));
  }
  for (const relativePath of sidecarFiles) {
    pushManifestFile(relativePath, join(qvpWorkDir, relativePath));
  }

  return {
    id: spec.id,
    type: "mushaf",
    name: spec.name_ar,
    description: spec.description_ar,
    version: EXPLICIT_RESOURCE_VERSION ?? 1,
    ...(upgradeNote ? { upgrade_note: upgradeNote } : {}),
    metadata: baseMetadata,
    files: manifestFiles,
  };
}

function resolveNextEntry(
  entry: ManifestResource,
  existing: ManifestResource | undefined,
): ManifestResource {
  const mergedMetadata = existing?.metadata || entry.metadata
    ? { ...(existing?.metadata ?? {}), ...(entry.metadata ?? {}) }
    : undefined;
  const nextBase: ManifestResource = {
    ...entry,
    ...(mergedMetadata ? { metadata: mergedMetadata } : {}),
  };
  if (EXPLICIT_RESOURCE_VERSION !== undefined) {
    return { ...nextBase, version: EXPLICIT_RESOURCE_VERSION };
  }
  const prevVer = typeof existing?.version === "number" && Number.isFinite(existing.version)
    ? existing.version
    : 0;
  if (!existing || prevVer <= 0) {
    return { ...nextBase, version: 1 };
  }
  const sameHashes =
    existing.files.length === entry.files.length &&
    existing.files.every((f, idx) => f.sha256 === entry.files[idx]?.sha256 && f.name === entry.files[idx]?.name);
  return { ...nextBase, version: sameHashes ? prevVer : prevVer + 1 };
}

function rewriteResourcesManifest(mushafEntries: ManifestResource[]): void {
  mkdirSync(RESOURCES_ROOT, { recursive: true });

  let existingResources: ManifestResource[] = [];
  if (existsSync(MANIFEST_PATH)) {
    const parsed = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as Partial<ResourcesManifest>;
    if (Array.isArray(parsed.resources)) {
      existingResources = parsed.resources;
    }
  }

  const existingByKey = new Map(existingResources.map((r) => [`${r.type}/${r.id}`, r]));
  const versionedEntries = mushafEntries.map((entry) =>
    resolveNextEntry(entry, existingByKey.get(`${entry.type}/${entry.id}`)),
  );
  const builtKeys = new Set(mushafEntries.map((r) => `${r.type}/${r.id}`));
  const preserved = existingResources.filter((r) => !builtKeys.has(`${r.type}/${r.id}`));

  const manifest: ResourcesManifest = {
    version: 2,
    resources: [...preserved, ...versionedEntries],
  };

  const tempManifestPath = `${MANIFEST_PATH}.tmp`;
  writeFileSync(tempManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
  renameSync(tempManifestPath, MANIFEST_PATH);
}

async function buildLetterLayerFiles(
  wordsDir: string,
  lettersWorkDir: string,
  wordsSvgDir: string,
  lettersDir: string,
  indexWorkDir: string,
  letterAdvances?: LetterAdvancesProvider,
): Promise<void> {
  mkdirSync(lettersDir, { recursive: true });
  mkdirSync(wordsDir, { recursive: true });
  mkdirSync(lettersWorkDir, { recursive: true });
  const wordsIndexDir = join(indexWorkDir, "words");
  const lettersIndexDir = join(indexWorkDir, "letters");
  mkdirSync(wordsIndexDir, { recursive: true });
  mkdirSync(lettersIndexDir, { recursive: true });

  const qpcByWordKey = (wordsJson: Record<string, PageWordEntry>) =>
    new Map(Object.entries(wordsJson).map(([key, entry]) => [key, entry.qpc]));

  for (const name of readdirSync(lettersWorkDir).filter((entry) => entry.endsWith(".svg")).sort()) {
    const stem = name.slice(0, -".svg".length);
    const wordsJson = JSON.parse(readFileSync(join(wordsDir, `${stem}.words.json`), "utf-8")) as Record<string, PageWordEntry>;
    const indexJson = buildWordsIndexJson(wordsJson);
    writeFileSync(join(wordsIndexDir, `${stem}.json`), indexJson, "utf-8");
    writeFileSync(join(lettersIndexDir, `${stem}.json`), indexJson, "utf-8");
    writeFileSync(
      join(lettersWorkDir, name),
      buildLettersSvg(readFileSync(join(lettersWorkDir, name), "utf-8"), qpcByWordKey(wordsJson), letterAdvances),
      "utf-8",
    );
  }
  runCommand([QVP_CONVERT_BIN, "letters", lettersWorkDir, wordsSvgDir, lettersDir, wordsIndexDir, lettersIndexDir]);
}

export async function ensureQuranTextData(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const [edition, sha256] of Object.entries(QURAN_TEXT_FILES)) {
    const url = `https://raw.githubusercontent.com/quran-ws/quran-text/${QURAN_TEXT_COMMIT}/data/mushaf/${edition}.json`;
    await downloadFile(url, join(dir, `${edition}.json`), sha256);
  }
}

export async function loadWordsByAyah(spec: RiwayahMushafSpec, dataDir: string): Promise<Map<string, PageWordEntry[]>> {
  const path = join(dataDir, `${spec.text_key}.json`);
  if (!existsSync(path)) {
    throw new Error(
      `Missing quran-text data for ${spec.id} at ${path}. Set QURAN_TEXT_DATA_DIR or let the build fetch it.`,
    );
  }
  const mushaf = await Mushaf.load(path);
  const byAyah = wordsByAyahFromMushaf(mushaf);
  if (spec.text_key === "duri") {
    splitAyahWords(byAyah, "67:30", 3, "67:31");
  }
  if (byAyah.size === 0) {
    throw new Error(`Empty quran-text word table for ${spec.id} (${path}).`);
  }
  return byAyah;
}

async function main(): Promise<void> {
  assertPrerequisites();
  mkdirSync(OUTPUT_ROOT, { recursive: true });
  mkdirSync(WORK_ROOT, { recursive: true });

  const quranTextDataDir = process.env.QURAN_TEXT_DATA_DIR ?? join(WORK_ROOT, "quran-text", "data", "mushaf");
  if (!process.env.QURAN_TEXT_DATA_DIR) {
    console.log(`[riwayah] Fetching quran-text editions into ${quranTextDataDir}...`);
    await ensureQuranTextData(quranTextDataDir);
  }

  const builtEntries: ManifestResource[] = [];

  for (const spec of RIWAYAT_MUSHAFS) {
    const zipPath = join(WORK_ROOT, `${spec.id}-svg.zip`);
    console.log(`[riwayah] Downloading ${spec.id} from ${spec.svg_zip_url}...`);
    await downloadFile(spec.svg_zip_url, zipPath, spec.svg_zip_sha256);

    const fontSpec = LAYOUT_FONT_FILES[spec.text_key];
    let letterAdvances: LetterAdvancesProvider | undefined;
    if (fontSpec) {
      const fontsDir = join(WORK_ROOT, "fonts");
      mkdirSync(fontsDir, { recursive: true });
      const fontPath = join(fontsDir, fontSpec.file);
      await downloadFile(`${LAYOUT_FONT_BASE_URL}/${fontSpec.file}`, fontPath, fontSpec.sha256);
      letterAdvances = createFontLetterAdvances(fontPath);
    }

    const entry = await buildRiwayahMushaf(spec, zipPath, await loadWordsByAyah(spec, quranTextDataDir), letterAdvances);
    builtEntries.push(entry);
    console.log(`[riwayah] Built ${spec.id} (${entry.files.length} pages)`);
  }

  rewriteResourcesManifest(builtEntries);
  rmSync(WORK_ROOT, { recursive: true, force: true });
  console.log(`[manifest] Updated ${MANIFEST_PATH} (${builtEntries.length} mushaf entries)`);
}

async function runSingleSvgMode(args: string[]): Promise<void> {
  assertPrerequisites();
  const inSvg = args[0];
  const outQvp = args[1];
  if (!inSvg || !outQvp) {
    throw new Error("Usage: --single-svg <in.svg> <out.qvp> [pageNo]");
  }
  const derived = /(\d{3})\.svg$/.exec(inSvg)?.[1];
  const pageNo = args[2] !== undefined ? Number(args[2]) : derived !== undefined ? Number(derived) : 0;
  if (!Number.isFinite(pageNo)) {
    throw new Error(`Invalid page number: ${args[2] ?? derived ?? "<none>"}`);
  }
  const preprocessed = preprocessQuranSvg(readFileSync(inSvg, "utf-8"), pageNo);
  const outSvg = outQvp.endsWith(".qvp") ? `${outQvp.slice(0, -4)}.preprocessed.svg` : `${outQvp}.preprocessed.svg`;
  writeFileSync(outSvg, preprocessed, "utf-8");
  runCommand([QVP_CONVERT_BIN, "svg2qvp", outSvg, outQvp]);
  console.log(await assertQvpInfo(outQvp));
}

if (import.meta.main) {
  const singleIdx = process.argv.indexOf("--single-svg");
  if (singleIdx >= 0) {
    await runSingleSvgMode(process.argv.slice(singleIdx + 1));
  } else {
    await main();
  }
}
