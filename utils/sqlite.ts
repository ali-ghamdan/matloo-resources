import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import {
  UnifiedTafsirBookSchema,
  UnifiedTafsirEntrySchema,
  UnifiedTafsirMetadataSchema,
  type UnifiedTafsirBook,
  type UnifiedTafsirMetadata,
} from "./schemas";

const DDL = `
PRAGMA journal_mode = OFF;
PRAGMA synchronous = OFF;

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE tafsir_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  surah INTEGER NOT NULL,
  ayah_from INTEGER NOT NULL,
  ayah_to INTEGER NOT NULL,
  ayah_key TEXT NOT NULL,
  text TEXT NOT NULL,
  UNIQUE(surah, ayah_from, ayah_to)
);

CREATE INDEX idx_tafsir_surah_ayah ON tafsir_entries(surah, ayah_from, ayah_to);
CREATE INDEX idx_tafsir_ayah_key ON tafsir_entries(ayah_key);

CREATE VIRTUAL TABLE tafsir_fts USING fts5(
  text,
  content='tafsir_entries',
  content_rowid='id'
);
`;

export function writeUnifiedTafsirSqlite(book: UnifiedTafsirBook, outputPath: string): void {
  const validated = UnifiedTafsirBookSchema.parse(book);
  mkdirSync(dirname(outputPath), { recursive: true });

  const tmpPath = `${outputPath}.tmp`;
  if (existsSync(tmpPath)) unlinkSync(tmpPath);

  const db = new Database(tmpPath, { create: true });
  try {
    db.exec(DDL);

    const insertMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
    const insertEntry = db.prepare(
      "INSERT INTO tafsir_entries (surah, ayah_from, ayah_to, ayah_key, text) VALUES (?, ?, ?, ?, ?)"
    );

    const writeAll = db.transaction(() => {
      for (const [key, value] of Object.entries(validated.metadata)) {
        insertMeta.run(key, String(value));
      }
      for (const entry of validated.entries) {
        insertEntry.run(entry.surah, entry.ayah_from, entry.ayah_to, entry.ayah_key, entry.text);
      }
      db.exec("INSERT INTO tafsir_fts(rowid, text) SELECT id, text FROM tafsir_entries;");
    });

    writeAll();
    db.exec("VACUUM;");
  } finally {
    db.close();
  }

  if (existsSync(outputPath)) unlinkSync(outputPath);
  renameSync(tmpPath, outputPath);
}

export function verifyUnifiedTafsirSqlite(sqlitePath: string): {
  metadata: UnifiedTafsirMetadata;
  entryCount: number;
  ftsCount: number;
} {
  const db = new Database(sqlitePath, { readonly: true });
  try {
    const metaRows = db.query("SELECT key, value FROM meta").all() as Array<{
      key: string;
      value: string;
    }>;
    const metaObj: Record<string, unknown> = {};
    for (const row of metaRows) {
      metaObj[row.key] = row.key === "entry_count" ? Number(row.value) : row.value;
    }

    const metadata = UnifiedTafsirMetadataSchema.parse(metaObj);

    const entryRows = db
      .query("SELECT surah, ayah_from, ayah_to, ayah_key, text FROM tafsir_entries ORDER BY surah, ayah_from, ayah_to")
      .all();

    if (entryRows.length !== metadata.entry_count) {
      throw new Error(
        `Entry count mismatch in ${sqlitePath}: meta=${metadata.entry_count}, rows=${entryRows.length}`
      );
    }

    for (const row of entryRows) {
      UnifiedTafsirEntrySchema.parse(row);
    }

    const ftsCountRow = db.query("SELECT COUNT(*) AS cnt FROM tafsir_fts").get() as { cnt: number };
    if (ftsCountRow.cnt !== entryRows.length) {
      throw new Error(
        `FTS5 index count mismatch in ${sqlitePath}: fts=${ftsCountRow.cnt}, rows=${entryRows.length}`
      );
    }

    return {
      metadata,
      entryCount: entryRows.length,
      ftsCount: ftsCountRow.cnt,
    };
  } finally {
    db.close();
  }
}
