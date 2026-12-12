# matloo-resources

Unified resource builder scripts for [Matloo](https://github.com/ali-ghamdan/matloo). Generated artifacts and `resources/manifest.json` are published to the [Hugging Face dataset repository](https://huggingface.co/datasets/ali-ghamdan/matloo-resources) via GitHub Actions.

## Project Structure

- `scripts/quranpediaTafsirBooks.ts` — Downloads allowed Quranpedia tafsir dumps (`.json.gz`), decompresses them, builds SQLite databases, and rewrites `resources/manifest.json`.
- `scripts/quranwsRiwayatMushafs.ts` — Downloads `quran-ws/quran-svg` riwayat archives, converts pages to `.qvp` via `qvp-convert`, packages `resources/mushaf/<id>/`, and updates `resources/manifest.json`.
- `.github/workflows/publish-hf.yml` — Builds generated resources in CI and uploads `resources/` to `ali-ghamdan/matloo-resources` on Hugging Face.
- `resources/` *(gitignored, hosted on Hugging Face)* — Generated `tafsir/`, `mushaf/`, and `manifest.json`.

## Prerequisites

- [Bun](https://bun.sh/) (`>= 1.1.0`)
- [`qvp-convert`](https://crates.io/crates/qvp-convert) (`cargo install qvp-convert`), `unzip`, and `zip` (for `mushaf:riwayat`)

## Setup

```bash
bun install
```

## Build Quranpedia Tafsir SQLite Files & Manifest

```bash
bun run tafsir:quranpedia
```

Override the download URL base if needed:

```bash
RESOURCES_BASE_URL="https://huggingface.co/datasets/ali-ghamdan/matloo-resources/resolve/main" bun run tafsir:quranpedia
```

Edit `allowed_books` in `scripts/quranpediaTafsirBooks.ts` to add or remove tafsir books from [Quranpedia Dumps](https://quranpedia.net/dumps).

## Build Riwayat Mushaf QVP Packs & Manifest

```bash
bun run mushaf:riwayat
```

Set `MUSHAF_ARCHIVE_MODE=false` to emit individual `001.qvp`–`604.qvp` files instead of a `.zip` archive.

## Tafsir SQLite Schema

Each `resources/tafsir/<book_slug>/<book_slug>.sqlite` contains two tables:

* `book`: `id`, `source_id`, `name`, `short_name`, `author`, `author_full_name`, `language`, `publisher`, `edition`, `publish_year`, `description`, `source`, `source_version`, `generated_at`
* `verses`: `id`, `surah`, `ayah`, `text` (with `UNIQUE(surah, ayah)` and index `idx_verses_surah_ayah`)

## Verification

```bash
bun run typecheck
bun test
```

The `qvp-convert` integration test is skipped unless `qvp-convert` is on `PATH`.
