// Минимальные типы pdfmake 0.3 (пакет типов @types/pdfmake описывает API 0.2).
declare module 'pdfmake' {
  interface FontDescriptor {
    normal: Buffer;
    bold: Buffer;
    italics: Buffer;
    bolditalics: Buffer;
  }
  interface OutputDocument {
    getBuffer(): Promise<Buffer>;
  }
  interface PdfMake {
    setFonts(fonts: Record<string, FontDescriptor>): void;
    setUrlAccessPolicy(policy: (url: string) => boolean): void;
    setLocalAccessPolicy(policy: (path: string) => boolean): void;
    createPdf(definition: Record<string, unknown>): OutputDocument;
  }
  const pdfmake: PdfMake;
  export default pdfmake;
}
