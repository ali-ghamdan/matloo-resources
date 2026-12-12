declare module "@quran.ws/engine" {
  export interface QvpWord {
    index: number;
    surah: number;
    ayah: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    firstPath: number;
    nPaths: number;
  }

  export interface QvpDecoration {
    index: number;
    decoration: number;
    surah: number;
    ayah: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    firstPath: number;
    nPaths: number;
  }

  export interface QvpPage {
    readonly words: QvpWord[];
    readonly decorations: QvpDecoration[];
    readonly table: Uint32Array;
    readonly ops: Uint8Array;
    readonly pts: Float32Array;
    attachWords(words: Record<string, unknown>): number;
    attachLetters(bytes: Uint8Array): boolean;
    hasLetters(): boolean;
    style(selector: unknown, color: string): number;
    setDefaultColor(color: string | number): void;
    theme(options: Record<string, unknown>): number;
    buildPaths(): unknown[];
    cropSvg(
      target: string | number | number[],
      options?: { pad?: number; keepAyahMarks?: boolean; background?: string | null },
    ): string | null;
    free(): void;
  }

  export interface QvpEngine {
    loadPage(bytes: Uint8Array): QvpPage;
    free(): void;
  }

  export namespace QvpEngine {
    function init(wasmBytes: Uint8Array): Promise<QvpEngine>;
  }

  export const QvpEngine: {
    init(wasmBytes: Uint8Array): Promise<QvpEngine>;
    new (): QvpEngine;
  };

  export const Sel: {
    wordChars(word: number, from: number, to?: number): unknown;
  };
}
