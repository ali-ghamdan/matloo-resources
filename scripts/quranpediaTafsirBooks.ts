import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

interface AllowedTafsirBook {
  /** Matloo resource ID (ASCII alphanumeric, `_`, `-`, `.` only). */
  slug: string;
  /** Numeric book ID on https://quranpedia.net/dumps */
  quranpedia_id: number;
  book_name: string;
  book_author: string;
  language: string;
  description_ar: string;
  dump_url: string;
}

interface RawQuranpediaAuthor {
  id?: number;
  ar_name?: string | null;
  full_name?: string | null;
}

interface RawQuranpediaLanguage {
  id?: number;
  name?: string | null;
  code?: string | null;
  direction?: string | null;
}

interface RawQuranpediaBook {
  id: number;
  name: string;
  short_name?: string | null;
  parts?: string | number | null;
  publish_year?: string | null;
  edition?: string | null;
  nasher?: string | null;
  author?: RawQuranpediaAuthor | null;
  language?: RawQuranpediaLanguage | null;
}

interface RawQuranpediaContentItem {
  text?: string | null;
  part?: string | null;
  page?: number | null;
  image?: string | null;
  ayahs?: string | null;
}

interface RawQuranpediaAyah {
  surah: number;
  ayah: number;
  content?: RawQuranpediaContentItem[];
}

interface RawQuranpediaDump {
  license?: {
    source?: string;
    version?: string;
  };
  book: RawQuranpediaBook;
  schema?: string;
  ayahs: RawQuranpediaAyah[];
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

const QURANPEDIA_DUMPS_BASE = "https://quranpedia.net/dumps";
const RESOURCES_BASE_URL = (
  process.env.RESOURCES_BASE_URL ??
  "https://huggingface.co/datasets/ali-ghamdan/matloo-resources/resolve/main"
).replace(/\/+$/, "");
const RESOURCES_ROOT = join(process.cwd(), "resources");
const OUTPUT_ROOT = join(RESOURCES_ROOT, "tafsir");
const MANIFEST_PATH = join(RESOURCES_ROOT, "manifest.json");
const SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

export const allowed_books: AllowedTafsirBook[] = [
  {
    slug: "al_mukhtasar",
    quranpedia_id: 503,
    book_name: "المختصر في تفسير القرآن الكريم",
    book_author: "مركز تفسير للدراسات القرآنية",
    language: "ar",
    description_ar: "المختصر في تفسير القرآن الكريم — مركز تفسير للدراسات القرآنية",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-503.json.gz`,
  },
  {
    slug: "ibn_abi_zamanin",
    quranpedia_id: 520,
    book_name: "تفسير القرآن العزيز",
    book_author: "ابن أبي زمنين",
    language: "ar",
    description_ar: "تفسير القرآن العزيز — أبو عبد الله محمد بن عبد الله بن أبي زمنين",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-520.json.gz`,
  },
  {
    slug: "ibn_kathir",
    quranpedia_id: 136,
    book_name: "تفسير القرآن العظيم",
    book_author: "ابن كثير",
    language: "ar",
    description_ar: "تفسير القرآن العظيم (تفسير ابن كثير) — طبعة دار طيبة",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-136.json.gz`,
  },
  {
    slug: "al_tabari",
    quranpedia_id: 4,
    book_name: "جامع البيان في تأويل آي القرآن",
    book_author: "الإمام الطبري",
    language: "ar",
    description_ar: "جامع البيان في تأويل آي القرآن (تفسير الطبري) — أبو جعفر محمد بن جرير الطبري",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-4.json.gz`,
  },
  {
    slug: "al_saadi",
    quranpedia_id: 3,
    book_name: "تيسير الكريم الرحمن في تفسير كلام المنان",
    book_author: "عبد الرحمن بن ناصر السعدي",
    language: "ar",
    description_ar: "تيسير الكريم الرحمن في تفسير كلام المنان (تفسير السعدي)",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-3.json.gz`,
  },
  {
    slug: "al_baghawi",
    quranpedia_id: 2,
    book_name: "معالم التنزيل",
    book_author: "الإمام البغوي",
    language: "ar",
    description_ar: "معالم التنزيل (تفسير البغوي) — محيي السنة أبو محمد الحسين بن مسعود البغوي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-2.json.gz`,
  },
  {
    slug: "adwa_al_bayan",
    quranpedia_id: 308,
    book_name: "أضواء البيان في إيضاح القرآن بالقرآن",
    book_author: "محمد الأمين الشنقيطي",
    language: "ar",
    description_ar: "أضواء البيان في إيضاح القرآن بالقرآن — الشيخ محمد الأمين الشنقيطي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-308.json.gz`,
  },
  {
    slug: "ibn_al_mundhir",
    quranpedia_id: 295,
    book_name: "تفسير القرآن",
    book_author: "ابن المنذر",
    language: "ar",
    description_ar: "تفسير القرآن (تفسير ابن المنذر) — أبو بكر محمد بن إبراهيم بن المنذر النيسابوري",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-295.json.gz`,
  },
  {
    slug: "ibn_abi_hatim",
    quranpedia_id: 149,
    book_name: "تفسير القرآن العظيم مسندًا عن رسول الله والصحابة والتابعين",
    book_author: "ابن أبي حاتم الرازي",
    language: "ar",
    description_ar: "تفسير القرآن العظيم (تفسير ابن أبي حاتم) — أبو محمد عبد الرحمن بن أبي حاتم الرازي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-149.json.gz`,
  },
  {
    slug: "al_tafsir_al_qayyim",
    quranpedia_id: 332,
    book_name: "التفسير القيم",
    book_author: "ابن قيم الجوزية",
    language: "ar",
    description_ar: "التفسير القيم من كلام ابن القيم — شمس الدين محمد بن أبي بكر ابن قيم الجوزية",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-332.json.gz`,
  },
  {
    slug: "mujahid",
    quranpedia_id: 269,
    book_name: "تفسير مجاهد",
    book_author: "مجاهد بن جبر",
    language: "ar",
    description_ar: "تفسير مجاهد — أبو الحجاج مجاهد بن جبر التابعي المكي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-269.json.gz`,
  },
  {
    slug: "sufyan_al_thawri",
    quranpedia_id: 27758,
    book_name: "تفسير سفيان الثوري",
    book_author: "سفيان الثوري",
    language: "ar",
    description_ar: "تفسير سفيان الثوري — أبو عبد الله سفيان بن سعيد بن مسروق الثوري الكوفي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-27758.json.gz`,
  },
  {
    slug: "imam_malik",
    quranpedia_id: 27765,
    book_name: "تفسير الإمام مالك",
    book_author: "الإمام مالك بن أنس",
    language: "ar",
    description_ar: "تفسير الإمام مالك (مجموع مروياته في التفسير)",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-27765.json.gz`,
  },
  {
    slug: "imam_al_shafii",
    quranpedia_id: 27767,
    book_name: "تفسير الإمام الشافعي",
    book_author: "الإمام الشافعي",
    language: "ar",
    description_ar: "تفسير الإمام الشافعي (جمع وتحقيق) — أبو عبد الله محمد بن إدريس الشافعي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-27767.json.gz`,
  },
  {
    slug: "al_nasai",
    quranpedia_id: 27759,
    book_name: "تفسير النسائي",
    book_author: "الإمام النسائي",
    language: "ar",
    description_ar: "تفسير النسائي (كتاب التفسير من السنن الكبرى) — أبو عبد الرحمن أحمد بن شعيب النسائي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-27759.json.gz`,
  },
  {
    slug: "abd_al_razzaq",
    quranpedia_id: 27770,
    book_name: "تفسير القرآن",
    book_author: "عبد الرزاق الصنعاني",
    language: "ar",
    description_ar: "تفسير القرآن (تفسير عبد الرزاق الصنعاني)",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-27770.json.gz`,
  },
  {
    slug: "al_muyassar",
    quranpedia_id: 32,
    book_name: "التفسير الميسر",
    book_author: "مجموعة من المؤلفين",
    language: "ar",
    description_ar: "التفسير الميسر — مجمع الملك فهد لطباعة المصحف الشريف",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-32.json.gz`,
  },
  {
    slug: "aysar_al_tafasir",
    quranpedia_id: 201,
    book_name: "أيسر التفاسير لكلام العلي الكبير",
    book_author: "أبو بكر جابر الجزائري",
    language: "ar",
    description_ar: "أيسر التفاسير لكلام العلي الكبير — الشيخ أبو بكر جابر الجزائري",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-201.json.gz`,
  },
  {
    slug: "yahya_ibn_sallam",
    quranpedia_id: 27766,
    book_name: "تفسير يحيى بن سلام",
    book_author: "يحيى بن سلام",
    language: "ar",
    description_ar: "تفسير يحيى بن سلام — يحيى بن سلام بن أبي ثعلبة التيمي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-27766.json.gz`,
  },
  {
    slug: "muqatil_ibn_sulayman",
    quranpedia_id: 27755,
    book_name: "تفسير مقاتل بن سليمان",
    book_author: "مقاتل بن سليمان",
    language: "ar",
    description_ar: "تفسير مقاتل بن سليمان — أبو الحسن مقاتل بن سليمان البلخي",
    dump_url: `${QURANPEDIA_DUMPS_BASE}/tafsir-book-27755.json.gz`,
  },
];

function cleanOptionalText(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function computeFileSha256(filePath: string): string {
  const bytes = readFileSync(filePath);
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return hasher.digest("hex");
}

async function downloadAndDecompress(url: string): Promise<RawQuranpediaDump> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`);
  }

  const compressed = new Uint8Array(await response.arrayBuffer());
  const decompressed = Bun.gunzipSync(compressed);
  const jsonText = new TextDecoder("utf-8").decode(decompressed);
  return JSON.parse(jsonText) as RawQuranpediaDump;
}

function buildTafsirSqlite(book: AllowedTafsirBook, dump: RawQuranpediaDump): {
  fileName: string;
  outputPath: string;
  verseCount: number;
  manifestEntry: ManifestResource;
} {
  if (!SEGMENT_RE.test(book.slug)) {
    throw new Error(`Invalid book slug "${book.slug}": must match ${SEGMENT_RE.source}`);
  }

  const bookDir = join(OUTPUT_ROOT, book.slug);
  mkdirSync(bookDir, { recursive: true });

  const fileName = `${book.slug}.sqlite`;
  const finalPath = join(bookDir, fileName);
  const tempPath = `${finalPath}.tmp`;
  rmSync(tempPath, { force: true });

  const db = new Database(tempPath, { create: true });

  try {
    db.run("PRAGMA journal_mode = DELETE;");
    db.run("PRAGMA synchronous = NORMAL;");

    db.run(`
      CREATE TABLE book (
        id TEXT PRIMARY KEY,
        source_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        short_name TEXT,
        author TEXT NOT NULL,
        author_full_name TEXT,
        language TEXT NOT NULL DEFAULT 'ar',
        publisher TEXT,
        edition TEXT,
        publish_year TEXT,
        description TEXT,
        source TEXT NOT NULL DEFAULT 'quranpedia',
        source_version TEXT,
        generated_at TEXT NOT NULL
      );
    `);

    db.run(`
      CREATE TABLE verses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        surah INTEGER NOT NULL,
        ayah INTEGER NOT NULL,
        text TEXT NOT NULL,
        UNIQUE(surah, ayah)
      );
    `);

    db.run("CREATE INDEX idx_verses_surah_ayah ON verses (surah, ayah);");

    const insertBook = db.prepare(`
      INSERT INTO book (
        id,
        source_id,
        name,
        short_name,
        author,
        author_full_name,
        language,
        publisher,
        edition,
        publish_year,
        description,
        source,
        source_version,
        generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `);

    const insertVerse = db.prepare(`
      INSERT INTO verses (surah, ayah, text)
      VALUES (?, ?, ?)
      ON CONFLICT(surah, ayah) DO UPDATE SET text = excluded.text;
    `);

    const rawBook = dump.book;
    const rawAuthorName = cleanOptionalText(rawBook.author?.ar_name);
    const rawAuthorFull = cleanOptionalText(rawBook.author?.full_name);
    const rawLanguage = cleanOptionalText(rawBook.language?.code) ?? book.language;
    const resourceVersion = cleanOptionalText(dump.license?.version) ?? "1.0.0";

    let verseCount = 0;

    const writeAll = db.transaction(() => {
      insertBook.run(
        book.slug,
        rawBook.id ?? book.quranpedia_id,
        book.book_name || cleanOptionalText(rawBook.name) || book.slug,
        cleanOptionalText(rawBook.short_name),
        book.book_author || rawAuthorName || "غير معروف",
        rawAuthorFull,
        rawLanguage,
        cleanOptionalText(rawBook.nasher),
        cleanOptionalText(rawBook.edition),
        cleanOptionalText(rawBook.publish_year),
        cleanOptionalText(book.description_ar),
        cleanOptionalText(dump.license?.source) ?? "https://quranpedia.net",
        resourceVersion,
        new Date().toISOString(),
      );

      for (const entry of dump.ayahs) {
        const text = (entry.content ?? [])
          .map((segment) => (segment.text ?? "").trim())
          .filter((part) => part.length > 0)
          .join("\n\n");

        if (text.length === 0) {
          continue;
        }

        insertVerse.run(entry.surah, entry.ayah, text);
        verseCount += 1;
      }
    });

    writeAll();

    const check = db.query("PRAGMA integrity_check;").get() as {
      integrity_check?: string;
    } | null;

    if (check?.integrity_check !== "ok") {
      throw new Error(`SQLite integrity check failed for ${book.slug}: ${JSON.stringify(check)}`);
    }

    db.close();
    renameSync(tempPath, finalPath);

    const size = statSync(finalPath).size;
    const sha256 = computeFileSha256(finalPath);

    const manifestEntry: ManifestResource = {
      id: book.slug,
      type: "tafsir",
      name: book.book_name,
      description: book.description_ar,
      version: 1,
      metadata: {
        author: book.book_author || rawAuthorName || "غير معروف",
        language: rawLanguage,
        verse_count: verseCount,
        source_version: resourceVersion,
      },
      files: [
        {
          name: fileName,
          archive: false,
          url: `${RESOURCES_BASE_URL}/resources/tafsir/${book.slug}/${fileName}`,
          sha256,
          size,
        },
      ],
    };

    return { fileName, outputPath: finalPath, verseCount, manifestEntry };
  } catch (error) {
    db.close();
    rmSync(tempPath, { force: true });
    throw error;
  }
}

function rewriteResourcesManifest(tafsirEntries: ManifestResource[]): void {
  mkdirSync(RESOURCES_ROOT, { recursive: true });

  let existingResources: ManifestResource[] = [];

  if (existsSync(MANIFEST_PATH)) {
    const parsed = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as Partial<ResourcesManifest>;
    if (Array.isArray(parsed.resources)) {
      existingResources = parsed.resources;
    }
  }

  const existingByKey = new Map(existingResources.map((r) => [`${r.type}/${r.id}`, r]));
  const versionedEntries = tafsirEntries.map((entry) => {
    const existing = existingByKey.get(`${entry.type}/${entry.id}`);
    const prevVer = typeof existing?.version === "number" && Number.isFinite(existing.version) ? existing.version : 0;
    if (!existing || prevVer <= 0) {
      return entry;
    }
    const sameHashes =
      existing.files.length === entry.files.length &&
      existing.files.every((f, idx) => f.sha256 === entry.files[idx]?.sha256 && f.name === entry.files[idx]?.name);
    return { ...entry, version: sameHashes ? prevVer : prevVer + 1 };
  });

  const builtKeys = new Set(tafsirEntries.map((r) => `${r.type}/${r.id}`));
  const preserved = existingResources.filter((r) => !builtKeys.has(`${r.type}/${r.id}`));

  const manifest: ResourcesManifest = {
    version: 2,
    resources: [...preserved, ...versionedEntries],
  };

  const tempManifestPath = `${MANIFEST_PATH}.tmp`;
  writeFileSync(tempManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
  renameSync(tempManifestPath, MANIFEST_PATH);
}

async function main(): Promise<void> {
  mkdirSync(OUTPUT_ROOT, { recursive: true });

  const builtManifestEntries: ManifestResource[] = [];

  for (const book of allowed_books) {
    console.log(`[tafsir] Downloading ${book.slug} (Quranpedia #${book.quranpedia_id})...`);
    const dump = await downloadAndDecompress(book.dump_url);

    console.log(`[tafsir] Building SQLite for ${book.slug}...`);
    const { outputPath, verseCount, manifestEntry } = buildTafsirSqlite(book, dump);
    builtManifestEntries.push(manifestEntry);

    console.log(`[tafsir] Wrote ${verseCount} verses -> ${outputPath}`);
  }

  rewriteResourcesManifest(builtManifestEntries);
  console.log(`[manifest] Rewrote ${MANIFEST_PATH} (${builtManifestEntries.length} tafsir entries)`);
}

if (import.meta.main) {
  await main();
}
