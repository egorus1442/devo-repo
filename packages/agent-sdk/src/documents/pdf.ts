import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import pdfmake from 'pdfmake';
/** Roboto из пакета pdfmake (кириллица и украинские буквы). Читается один раз. */
let fonts: Parameters<typeof pdfmake.setFonts>[0] | null = null;
function loadFonts() {
  if (fonts) return fonts;
  const dir = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfmake/package.json')), 'fonts', 'Roboto');
  const read = (name: string) => readFileSync(path.join(dir, name));
  fonts = {
    Roboto: {
      normal: read('Roboto-Regular.ttf'),
      bold: read('Roboto-Medium.ttf'),
      italics: read('Roboto-Italic.ttf'),
      bolditalics: read('Roboto-MediumItalic.ttf'),
    },
  };
  return fonts;
}

export function createPdf(definition: Record<string, unknown>, customFonts: Record<string, Buffer> = {}) {
  const fonts = { ...loadFonts() };
  for (const [family, bytes] of Object.entries(customFonts)) {
    fonts[family] = { normal: bytes, bold: bytes, italics: bytes, bolditalics: bytes };
  }
  pdfmake.setFonts(fonts);
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy(() => false);
  return pdfmake.createPdf(definition).getBuffer();
}
