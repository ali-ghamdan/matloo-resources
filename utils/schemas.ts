import { z } from "zod";

export const UNIFIED_SCHEMA_VERSION = "1.0.0";

export const SurahNumberSchema = z.number().int().min(1).max(114);
export const AyahNumberSchema = z.number().int().min(0).max(286);

export const UnifiedTafsirEntrySchema = z
  .object({
    surah: SurahNumberSchema,
    ayah_from: AyahNumberSchema,
    ayah_to: AyahNumberSchema,
    ayah_key: z.string().regex(/^\d{1,3}:\d{1,3}(-\d{1,3})?$/),
    text: z.string().trim().min(1),
  })
  .refine((entry) => entry.ayah_to >= entry.ayah_from, {
    message: "ayah_to must be greater than or equal to ayah_from",
    path: ["ayah_to"],
  });

export type UnifiedTafsirEntry = z.infer<typeof UnifiedTafsirEntrySchema>;

export const UnifiedTafsirMetadataSchema = z.object({
  schema_version: z.literal(UNIFIED_SCHEMA_VERSION),
  book_id: z.string().trim().min(1),
  title: z.string().trim().min(1),
  author: z.string().trim().min(1),
  source: z.string().trim().min(1),
  source_version: z.string().trim().min(1),
  license: z.string().trim().min(1),
  generated_at: z.string().datetime(),
  entry_count: z.number().int().min(1),
});

export type UnifiedTafsirMetadata = z.infer<typeof UnifiedTafsirMetadataSchema>;

export const UnifiedTafsirBookSchema = z
  .object({
    metadata: UnifiedTafsirMetadataSchema,
    entries: z.array(UnifiedTafsirEntrySchema).min(1),
  })
  .refine((book) => book.metadata.entry_count === book.entries.length, {
    message: "metadata.entry_count must match entries.length",
    path: ["metadata", "entry_count"],
  });

export type UnifiedTafsirBook = z.infer<typeof UnifiedTafsirBookSchema>;

export const QuranpediaLicenseSchema = z
  .object({
    version: z.string().optional(),
    name: z.string().optional(),
    source: z.string().optional(),
    url: z.string().optional(),
  })
  .passthrough();

export const QuranpediaAyahRecordSchema = z
  .object({
    surah: z.coerce.number().int().min(1).max(114).optional(),
    surah_number: z.coerce.number().int().min(1).max(114).optional(),
    sura: z.coerce.number().int().min(1).max(114).optional(),
    ayah: z.coerce.number().int().min(0).max(286).optional(),
    ayah_number: z.coerce.number().int().min(0).max(286).optional(),
    aya: z.coerce.number().int().min(0).max(286).optional(),
    ayah_from: z.coerce.number().int().min(0).max(286).optional(),
    ayah_to: z.coerce.number().int().min(0).max(286).optional(),
    text: z.string().optional(),
    tafsir: z.string().optional(),
    content: z.string().optional(),
    body: z.string().optional(),
  })
  .passthrough();

export const QuranpediaBookMetaEntrySchema = z
  .object({
    id: z.union([z.number().int(), z.string()]),
    name: z.string().optional(),
    title: z.string().optional(),
    author: z.union([z.string(), z.object({ name: z.string().optional() }).passthrough()]).optional(),
    author_name: z.string().optional(),
  })
  .passthrough();

export type QuranpediaBookMetaEntry = z.infer<typeof QuranpediaBookMetaEntrySchema>;

export function buildAyahKey(surah: number, ayahFrom: number, ayahTo: number): string {
  return ayahFrom === ayahTo ? `${surah}:${ayahFrom}` : `${surah}:${ayahFrom}-${ayahTo}`;
}
