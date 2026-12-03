import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeQuranpediaTafsir, readJsonOrGzip } from "../utils/quranpedia";
import { UnifiedTafsirEntrySchema } from "../utils/schemas";
import { verifyUnifiedTafsirSqlite, writeUnifiedTafsirSqlite } from "../utils/sqlite";

const tempDir = mkdtempSync(join(tmpdir(), "matloo-resources-test-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("Quranpedia tafsir -> unified SQLite pipeline", () => {
  test("converts gzipped Quranpedia JSON into verified unified SQLite with FTS5", () => {
    const samplePayload = {
      license: { version: "2026-12-01", name: "Quranpedia Dump" },
      book: { title: "تفسير السعدي", author: "عبد الرحمن السعدي" },
      data: {
        "1:1": { text: "بسم الله الرحمن الرحيم: أي أبتدئ بكل اسم لله تعالى." },
        "1:2": { text: "الحمد لله رب العالمين: الثناء على الله بصفات الكمال." },
        "2:1-2": { text: "الم ذلك الكتاب لا ريب فيه هدى للمتقين." },
      },
    };

    const gzPath = join(tempDir, "tafsir-book-3.json.gz");
    writeFileSync(gzPath, Bun.gzipSync(Buffer.from(JSON.stringify(samplePayload), "utf-8")));

    const parsedRaw = readJsonOrGzip(gzPath);
    const normalized = normalizeQuranpediaTafsir(parsedRaw, { filePath: gzPath });

    expect(normalized.metadata.book_id).toBe("3");
    expect(normalized.metadata.title).toBe("تفسير السعدي");
    expect(normalized.entries).toHaveLength(3);
    expect(normalized.entries[2]?.ayah_key).toBe("2:1-2");

    const sqlitePath = join(tempDir, "tafsir-book-3.sqlite");
    writeUnifiedTafsirSqlite(normalized, sqlitePath);

    const verified = verifyUnifiedTafsirSqlite(sqlitePath);
    expect(verified.entryCount).toBe(3);
    expect(verified.ftsCount).toBe(3);

    const db = new Database(sqlitePath, { readonly: true });
    const ftsMatches = db
      .query("SELECT rowid FROM tafsir_fts WHERE tafsir_fts MATCH 'للمتقين'")
      .all();
    db.close();
    expect(ftsMatches).toHaveLength(1);
  });

  test("rejects invalid ayah ranges via Zod", () => {
    const result = UnifiedTafsirEntrySchema.safeParse({
      surah: 1,
      ayah_from: 5,
      ayah_to: 2,
      ayah_key: "1:5-2",
      text: "نص غير صالح",
    });
    expect(result.success).toBe(false);
  });
});
