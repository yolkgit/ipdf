// PDF를 PNG로 뽑아 눈으로 확인한다 (개발 도구 — 배포에는 필요 없음).
//   node scripts/render-preview.mjs <pdf경로> [출력경로] [페이지]
import { readFile, writeFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const [src, out = 'data/preview.png', pageNo = '1'] = process.argv.slice(2);
if (!src) {
  console.error('사용법: node scripts/render-preview.mjs <pdf경로> [출력경로] [페이지]');
  process.exit(1);
}

const pdf = await getDocument({
  data: new Uint8Array(await readFile(src)),
  useSystemFonts: false,
  standardFontDataUrl: new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname.replace(/^\//, ''),
}).promise;

const page = await pdf.getPage(Number(pageNo));
const viewport = page.getViewport({ scale: 1.6 });
const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, canvas.width, canvas.height);

await page.render({ canvasContext: ctx, viewport }).promise;
await writeFile(out, canvas.toBuffer('image/png'));
console.log(`${out} (${canvas.width}×${canvas.height}) 저장 완료 — ${pdf.numPages}쪽 중 ${pageNo}쪽`);
