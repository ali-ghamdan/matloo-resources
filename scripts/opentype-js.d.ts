declare module "opentype.js" {
  export interface Glyph {
    readonly advanceWidth?: number;
  }
  export interface Font {
    charToGlyph(char: string): Glyph;
  }
  export function parse(buffer: ArrayBuffer): Font;
}
