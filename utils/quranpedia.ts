import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  buildAyahKey,
  QuranpediaAyahRecordSchema,
  QuranpediaBookMetaEntrySchema,
  QuranpediaLicenseSchema,
  UNIFIED_SCHEMA_VERSION,
  UnifiedTafsirBookSchema,
  UnifiedTafsirEntrySchema,
  type UnifiedTafsirBook,
  type UnifiedTafsirEntry,
} from "./schemas";

export interface QuranpediaBookLookup {
  title?: string;
  author?: string;
}

export interface NormalizeOptions {
  filePath: string;
  bookIdOverride?: string;
  titleOverride?: string;
  authorOverride?: string;
  booksIndex?: Map<string, QuranpediaBookLookup>;
}

export function readJsonOrGzip(filePath: string): unknown {
  const rawBytes = readFileSync(filePath);
  const text = filePath.endsWith(".gz")
    ? new TextDecoder("utf-8").decode(Bun.gunzipSync(rawBytes))
    : new TextDecoder("utf-8").decode(rawBytes);
  return JSON.parse(text);
}

export function loadBooksMetaIndex(booksMetaPath: string): Map<string, QuranpediaBookLookup> {
  const raw = readJsonOrGzip(booksMetaPath);
  const map = new Map<string, QuranpediaBookLookup>();

  const list: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && Array.isArray((raw as Record<string, unknown>).data)
      ? ((raw as Record<string, unknown>).data as unknown[])
      : typeof raw === "object" && raw !== null && Array.isArray((raw as Record<string, unknown>).books)
        ? ((raw as Record<string, unknown>).books as unknown[])
        : [];

  for (const item of list) {
    const parsed = QuranpediaBookMetaEntrySchema.safeParse(item);
    if (!parsed.success) continue;
    const id = String(parsed.data.id);
    const title = parsed.data.title ?? parsed.data.name;
    const author =
      parsed.data.author_name ??
      (typeof parsed.data.author === "string" ? parsed.data.author : parsed.data.author?.name);
    map.set(id, { title, author });
  }

  return map;
}

export function inferBookIdFromFilename(filePath: string): string {
  const name = basename(filePath);
  const match = name.match(/tafsir-book-(\d+)/i);
  if (match?.[1]) return match[1];
  return name.replace(/\.json(\.gz)?$/i, "");
}

function extractText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    const joined = value
      .map((item) => extractText(item))
      .filter((part): part is string => part !== null)
      .join("\n\n")
      .trim();
    return joined.length > 0 ? joined : null;
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>;
    const candidate = rec.text ?? rec.tafsir ?? rec.content ?? rec.body;
    if (candidate !== undefined) return extractText(candidate);
  }
  return null;
}

function parseCompositeKey(key: string): { surah: number; ayahFrom: number; ayahTo: number } | null {
  const match = key.match(/^(\d{1,3}):(\d{1,3})(?:-(\d{1,3}))?$/);
  if (!match) return null;
  const surah = Number(match[1]);
  const ayahFrom = Number(match[2]);
  const ayahTo = match[3] ? Number(match[3]) : ayahFrom;
  if (surah < 1 || surah > 114 || ayahFrom < 0 || ayahTo < ayahFrom) return null;
  return { surah, ayahFrom, ayahTo };
}

function collectRawEntries(payload: unknown): UnifiedTafsirEntry[] {
  const collected: UnifiedTafsirEntry[] = [];

  const pushEntry = (surah: number, ayahFrom: number, ayahTo: number, text: string) => {
    const validated = UnifiedTafsirEntrySchema.parse({
      surah,
      ayah_from: ayahFrom,
      ayah_to: ayahTo,
      ayah_key: buildAyahKey(surah, ayahFrom, ayahTo),
      text,
    });
    collected.push(validated);
  };

  const inspectNode = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) {
        const parsed = QuranpediaAyahRecordSchema.safeParse(item);
        if (!parsed.success) continue;
        const d = parsed.data;
        const surah = d.surah ?? d.surah_number ?? d.sura;
        const ayahFrom = d.ayah_from ?? d.ayah ?? d.ayah_number ?? d.aya;
        const ayahTo = d.ayah_to ?? ayahFrom;
        const text = extractText(d.text ?? d.tafsir ?? d.content ?? d.body);
        if (surah !== undefined && ayahFrom !== undefined && ayahTo !== undefined && text) {
          pushEntry(surah, ayahFrom, ayahTo, text);
        }
      }
      return;
    }

    if (typeof node !== "object" || node === null) return;
    const obj = node as Record<string, unknown>;

    // Shape 1: wrapper object containing data / ayahs / verses / items
    const wrapper = obj.data ?? obj.ayahs ?? obj.verses ?? obj.items;
    if (wrapper !== undefined) {
      inspectNode(wrapper);
      if (collected.length > 0) return;
    }

    // Shape 2: flat map keyed by "surah:ayah" or "surah:ayahFrom-ayahTo"
    // Shape 3: nested map keyed by surah number -> ayah number -> text/object
    for (const [k, v] of Object.entries(obj)) {
      if (k === "license" || k === "metadata" || k === "meta" || k === "book") continue;

      const composite = parseCompositeKey(k);
      if (composite) {
        const text = extractText(v);
        if (text) pushEntry(composite.surah, composite.ayahFrom, composite.ayahTo, text);
        continue;
      }

      if (/^\d{1,3}$/.test(k)) {
        const surahNum = Number(k);
        if (surahNum >= 1 && surahNum <= 114 && typeof v === "object" && v !== null && !Array.isArray(v)) {
          for (const [ak, av] of Object.entries(v as Record<string, unknown>)) {
            if (!/^\d{1,3}(?:-\d{1,3})?$/.test(ak)) continue;
            const parts = ak.split("-").map(Number);
            const ayahFrom = parts[0]!;
            const ayahTo = parts[1] ?? ayahFrom;
            const text = extractText(av);
            if (text) pushEntry(surahNum, ayahFrom, ayahTo, text);
          }
        }
      }
    }
  };

  inspectNode(payload);

  // Deduplicate by (surah, ayah_from, ayah_to) preserving order, then sort canonically
  const deduped = new Map<string, UnifiedTafsirEntry>();
  for (const entry of collected) {
    const existing = deduped.get(entry.ayah_key);
    if (!existing) {
      deduped.set(entry.ayah_key, entry);
    } else if (!existing.text.includes(entry.text)) {
      deduped.set(entry.ayah_key, {
        ...existing,
        text: `${existing.text}\n\n${entry.text}`,
      });
    }
  }

  return Array.from(deduped.values()).sort(
    (a, b) => a.surah - b.surah || a.ayah_from - b.ayah_from || a.ayah_to - b.ayah_to
  );
}

export function normalizeQuranpediaTafsir(
  payload: unknown,
  options: NormalizeOptions
): UnifiedTafsirBook {
  const bookId = options.bookIdOverride ?? inferBookIdFromFilename(options.filePath);
  const indexedMeta = options.booksIndex?.get(bookId);

  const root = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
  const licenseParsed = QuranpediaLicenseSchema.safeParse(root.license);
  const bookObj =
    typeof root.book === "object" && root.book !== null ? (root.book as Record<string, unknown>) : {};

  const rawTitle =
    options.titleOverride ??
    indexedMeta?.title ??
    (typeof bookObj.title === "string" ? bookObj.title : undefined) ??
    (typeof bookObj.name === "string" ? bookObj.name : undefined) ??
    (typeof root.title === "string" ? root.title : undefined) ??
    `Quranpedia Tafsir Book #${bookId}`;

  const rawAuthor =
    options.authorOverride ??
    indexedMeta?.author ??
    (typeof bookObj.author === "string" ? bookObj.author : undefined) ??
    (typeof root.author === "string" ? root.author : undefined) ??
    "Unknown";

  const entries = collectRawEntries(payload);
  if (entries.length === 0) {
    throw new Error(
      `No valid tafsir entries could be extracted from "${options.filePath}". Check the input JSON structure.`
    );
  }

  return UnifiedTafsirBookSchema.parse({
    metadata: {
      schema_version: UNIFIED_SCHEMA_VERSION,
      book_id: bookId,
      title: rawTitle,
      author: rawAuthor,
      source: "quranpedia.net",
      source_version: licenseParsed.success && licenseParsed.data.version ? licenseParsed.data.version : "unknown",
      license:
        licenseParsed.success && licenseParsed.data.name
          ? licenseParsed.data.name
          : "Quranpedia Open Dump (attribution required on redistribution)",
      generated_at: new Date().toISOString(),
      entry_count: entries.length,
    },
    entries,
  });
}
