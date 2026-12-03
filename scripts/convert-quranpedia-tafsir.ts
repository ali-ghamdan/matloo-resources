#!/usr/bin/env bun
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  inferBookIdFromFilename,
  loadBooksMetaIndex,
  normalizeQuranpediaTafsir,
  readJsonOrGzip,
} from "../utils/quranpedia";
import { verifyUnifiedTafsirSqlite, writeUnifiedTafsirSqlite } from "../utils/sqlite";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    input: { type: "string", short: "i" },
    output: { type: "string", short: "o", default: "resources/tafsir" },
    "books-meta": { type: "string", short: "m" },
    "book-id": { type: "string" },
    title: { type: "string" },
    author: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
});

if (values.help || !values.input) {
  console.log(`Usage:
  bun run scripts/convert-quranpedia-tafsir.ts --input <file-or-dir> [options]

Options:
  -i, --input <path>        Path to a tafsir-book-*.json(.gz) file or a directory of files (required)
  -o, --output <dir>        Output directory for .sqlite files (default: resources/tafsir)
  -m, --books-meta <path>   Optional Quranpedia books.json(.gz) for title/author metadata lookup
      --book-id <id>        Override book ID (single-file mode)
      --title <title>       Override book title (single-file mode)
      --author <author>     Override author name (single-file mode)
  -h, --help                Show this help message`);
  process.exit(values.help ? 0 : 1);
}

const inputPath = resolve(values.input);
const outputDir = resolve(values.output ?? "resources/tafsir");
const booksIndex = values["books-meta"] ? loadBooksMetaIndex(resolve(values["books-meta"])) : undefined;

const stat = statSync(inputPath);
const files = stat.isDirectory()
  ? readdirSync(inputPath)
      .filter((f) => /\.json(\.gz)?$/i.test(f))
      .sort()
      .map((f) => join(inputPath, f))
  : [inputPath];

if (files.length === 0) {
  console.error(`No .json or .json.gz files found in: ${inputPath}`);
  process.exit(1);
}

let converted = 0;
for (const filePath of files) {
  const payload = readJsonOrGzip(filePath);
  const singleFileMode = files.length === 1;
  const book = normalizeQuranpediaTafsir(payload, {
    filePath,
    bookIdOverride: singleFileMode ? values["book-id"] : undefined,
    titleOverride: singleFileMode ? values.title : undefined,
    authorOverride: singleFileMode ? values.author : undefined,
    booksIndex,
  });

  const bookId = book.metadata.book_id || inferBookIdFromFilename(filePath);
  const outFile = join(outputDir, `tafsir-book-${bookId}.sqlite`);

  writeUnifiedTafsirSqlite(book, outFile);
  const verified = verifyUnifiedTafsirSqlite(outFile);

  converted += 1;
  console.log(
    `[OK] ${outFile} | book_id=${verified.metadata.book_id} | entries=${verified.entryCount} | fts=${verified.ftsCount} | title="${verified.metadata.title}"`
  );
}

console.log(`Done. Converted and Zod-verified ${converted} tafsir book(s).`);
