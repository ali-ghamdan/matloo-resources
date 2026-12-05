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

interface RiwayahMushafSpec {
  /** Matloo resource ID (ASCII alphanumeric, `_`, `-`, `.` only). */
  id: string;
  name_ar: string;
  description_ar: string;
  svg_zip_url: string;
  svg_zip_sha256: string;
}

interface ManifestFile {
  name: string;
  download_url: string;
  sha256: string;
  size: number;
}

interface ManifestResource {
  id: string;
  type: string;
  name_ar: string;
  description_ar: string;
  version: string;
  archive: boolean;
  archive_url?: string;
  archive_sha256?: string;
  archive_size?: number;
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
  "https://raw.githubusercontent.com/ali-ghamdan/matloo-resources/main"
).replace(/\/+$/, "");

const RESOURCE_VERSION = process.env.RIWAYAT_VERSION ?? "1.1.1";
const QVP_CONVERT_BIN = process.env.QVP_CONVERT_BIN ?? "qvp-convert";
const ARCHIVE_MODE = (process.env.MUSHAF_ARCHIVE_MODE ?? "true").toLowerCase() !== "false";

const REPO_ROOT = join(import.meta.dir, "..");
const RESOURCES_ROOT = join(REPO_ROOT, "resources");
const OUTPUT_ROOT = join(RESOURCES_ROOT, "mushaf");
const MANIFEST_PATH = join(RESOURCES_ROOT, "manifest.json");
const WORK_ROOT = join(REPO_ROOT, ".tmp-riwayat-build");

const RIWAYAT_MUSHAFS: readonly RiwayahMushafSpec[] = [
  {
    id: "warsh_madani",
    name_ar: "مصحف المدينة برواية ورش عن نافع",
    description_ar: "مصحف مجمع الملك فهد لطباعة المصحف الشريف — رواية ورش عن نافع من طريق الأزرق",
    svg_zip_url: `${QURAN_SVG_RELEASE_BASE}/warsh-kfqc-svg.zip`,
    svg_zip_sha256: "bee1286ad1993e7c9feb835c2ab3018454bcb5915c48ec19f6073f70921280f2",
  },
  {
    id: "qalon_madani",
    name_ar: "مصحف المدينة برواية قالون عن نافع",
    description_ar: "مصحف مجمع الملك فهد لطباعة المصحف الشريف — رواية قالون عن نافع",
    svg_zip_url: `${QURAN_SVG_RELEASE_BASE}/qalon-kfqc-svg.zip`,
    svg_zip_sha256: "4f6b42a9247048addeeca498bf69c789a730dc503fc372324b1114f03e0d7b3b",
  },
  {
    id: "shubah_madani",
    name_ar: "مصحف المدينة برواية شعبة عن عاصم",
    description_ar: "مصحف مجمع الملك فهد لطباعة المصحف الشريف — رواية شعبة عن عاصم",
    svg_zip_url: `${QURAN_SVG_RELEASE_BASE}/shubah-kfqc-svg.zip`,
    svg_zip_sha256: "1b37e01d3b3e605aec3c253ec3122970255ed5c05c3e9f6158811e63378e37ed",
  },
  {
    id: "douri_madani",
    name_ar: "مصحف المدينة برواية الدوري عن أبي عمرو",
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

async function downloadFile(url: string, destPath: string, expectedSha256?: string): Promise<void> {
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

function resolveSvgDir(extractedDir: string): string {
  const directSvg = join(extractedDir, "svg");
  if (existsSync(directSvg)) {
    return directSvg;
  }
  return extractedDir;
}

async function convertSvgPagesToQvp(svgDir: string, qvpWorkDir: string): Promise<string[]> {
  const svgFiles = readdirSync(svgDir)
    .filter((name) => /^\d{3}\.svg$/.test(name))
    .sort();

  if (svgFiles.length === 0) {
    throw new Error(`No NNN.svg page files found in ${svgDir}`);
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
        join(svgDir, svgName),
        join(qvpWorkDir, qvpName),
      ]);
    }
  });

  await Promise.all(workers);
  return svgFiles.map((name) => name.replace(/\.svg$/, ".qvp"));
}

async function buildRiwayahMushaf(
  spec: RiwayahMushafSpec,
  svgZipPath: string,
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
  console.log(`[riwayah] Converting 604 page SVGs to .qvp via ${QVP_CONVERT_BIN} svg2qvp...`);
  const qvpFiles = await convertSvgPagesToQvp(svgDir, qvpWorkDir);

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  const manifestFiles: ManifestFile[] = [];
  for (const fileName of qvpFiles) {
    const srcPath = join(qvpWorkDir, fileName);
    const sha256 = computeFileSha256(srcPath);
    const size = statSync(srcPath).size;

    if (!ARCHIVE_MODE) {
      renameSync(srcPath, join(targetDir, fileName));
    }

    manifestFiles.push({
      name: fileName,
      download_url: `${RESOURCES_BASE_URL}/resources/mushaf/${spec.id}/${fileName}`,
      sha256,
      size,
    });
  }

  if (ARCHIVE_MODE) {
    const archiveName = `${spec.id}.zip`;
    const archivePath = join(targetDir, archiveName);
    console.log(`[riwayah] Packing ${qvpFiles.length} .qvp pages into ${archiveName}...`);
    runCommand(["zip", "-q", "-9", archivePath, ...qvpFiles], qvpWorkDir);

    const archiveSha256 = computeFileSha256(archivePath);
    const archiveSize = statSync(archivePath).size;

    return {
      id: spec.id,
      type: "mushaf",
      name_ar: spec.name_ar,
      description_ar: spec.description_ar,
      version: RESOURCE_VERSION,
      archive: true,
      archive_url: `${RESOURCES_BASE_URL}/resources/mushaf/${spec.id}/${archiveName}`,
      archive_sha256: archiveSha256,
      archive_size: archiveSize,
      files: manifestFiles,
    };
  }

  return {
    id: spec.id,
    type: "mushaf",
    name_ar: spec.name_ar,
    description_ar: spec.description_ar,
    version: RESOURCE_VERSION,
    archive: false,
    files: manifestFiles,
  };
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

  const builtKeys = new Set(mushafEntries.map((r) => `${r.type}/${r.id}`));
  const preserved = existingResources.filter((r) => !builtKeys.has(`${r.type}/${r.id}`));

  const manifest: ResourcesManifest = {
    version: 1,
    resources: [...preserved, ...mushafEntries],
  };

  const tempManifestPath = `${MANIFEST_PATH}.tmp`;
  writeFileSync(tempManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
  renameSync(tempManifestPath, MANIFEST_PATH);
}

async function main(): Promise<void> {
  assertPrerequisites();
  mkdirSync(OUTPUT_ROOT, { recursive: true });
  mkdirSync(WORK_ROOT, { recursive: true });

  const builtEntries: ManifestResource[] = [];

  for (const spec of RIWAYAT_MUSHAFS) {
    const zipPath = join(WORK_ROOT, `${spec.id}-svg.zip`);
    console.log(`[riwayah] Downloading ${spec.id} from ${spec.svg_zip_url}...`);
    await downloadFile(spec.svg_zip_url, zipPath, spec.svg_zip_sha256);

    const entry = await buildRiwayahMushaf(spec, zipPath);
    builtEntries.push(entry);
    console.log(`[riwayah] Built ${spec.id} (${entry.files.length} pages)`);
  }

  rewriteResourcesManifest(builtEntries);
  rmSync(WORK_ROOT, { recursive: true, force: true });
  console.log(`[manifest] Updated ${MANIFEST_PATH} (${builtEntries.length} mushaf entries)`);
}

if (import.meta.main) {
  await main();
}
