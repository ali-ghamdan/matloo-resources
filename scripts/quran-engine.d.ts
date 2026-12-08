declare module "@quran.ws/engine" {
  export interface QvpPage {
    attachWords(words: Record<string, unknown>): number;
    attachLetters(bytes: Uint8Array): boolean;
    hasLetters(): boolean;
    style(selector: unknown, color: string): number;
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
