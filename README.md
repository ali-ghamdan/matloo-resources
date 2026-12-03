# matloo-resources

Unified resource conversion scripts, Zod validation schemas, and generated SQLite artifacts for Matloo.

## Project Structure

- `scripts/` — Bun TypeScript scripts for converting external resources into unified formats.
- `resources/` — Generated output files (tracked in Git; not ignored in `.gitignore`).
- `utils/` — Shared Zod schemas (`schemas.ts`), Quranpedia parser (`quranpedia.ts`), and unified SQLite writer/verifier (`sqlite.ts`).

## Prerequisites

- [Bun](https://bun.sh/) (`>= 1.1.0`)

## Setup

```bash
bun install
```

## Convert Quranpedia Tafsir Books to Unified SQLite

Single `.json.gz` file:

```bash
bun run convert:quranpedia -- --input ./tafsir-book-3.json.gz --output resources/tafsir
```

Directory of `.json.gz` files with `books.json.gz` metadata:

```bash
bun run convert:quranpedia -- --input ./quranpedia-tafsirs --books-meta ./books.json.gz --output resources/tafsir
```

## Verification

```bash
bun run typecheck
bun test
```
