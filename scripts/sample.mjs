// 저장 결과를 눈으로 확인하는 견본 만들기.  node scripts/diag.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { subsetFont, useHarfbuzz } from '../public/js/fontsubset.js';
import { drawAnnotation, sanitizeText } from '../public/js/editor/draw.js';

const url = (p) => new URL(p, import.meta.url);
useHarfbuzz(async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(url('../public/vendor/hb-subset.wasm')));
  return instance.exports;
});
const fullFont = await readFile(url('../public/fonts/NotoSansKR-VF.ttf'));

const A4 = [595.28, 841.89];
const annots = [
  { page: 1, type: 'text', x: 50, y: 760, w: 500, h: 34, z: 0,
    data: { text: '아스팔트 콘크리트 생산 실적 보고서', size: 22, color: '#111111', bold: true, padding: 0 } },
  { page: 1, type: 'highlight', x: 50, y: 700, w: 250, h: 20, z: 1, data: { color: '#ffe957', opacity: 0.45 } },
  { page: 1, type: 'text', x: 52, y: 700, w: 300, h: 20, z: 2,
    data: { text: '형광펜으로 칠한 줄입니다', size: 13, color: '#111111', padding: 0 } },
  { page: 1, type: 'text', x: 50, y: 560, w: 300, h: 120, z: 3,
    data: { text: '좁은 상자에 긴 문장을 넣으면 이렇게 자동으로 줄이 바뀝니다. 띄어쓰기 간격이 정상인지 확인하세요. 決裁 稟議 支出 등 한자도 나옵니다.',
      size: 12, color: '#111111' } },
  { page: 1, type: 'rect', x: 380, y: 560, w: 170, h: 120, z: 4, data: { stroke: '#d32f2f', lineWidth: 1.6 } },
  { page: 1, type: 'text', x: 392, y: 600, w: 150, h: 70, z: 5,
    data: { text: '생산량 1,250㎡\n배합온도 165℃\n금액 ￦12,500,000', size: 12, color: '#c0392b' } },
  { page: 1, type: 'arrow', x: 340, y: 640, w: 34, h: 0, z: 6, data: { stroke: '#1565c0', lineWidth: 2 } },
  { page: 1, type: 'ink', x: 60, y: 440, w: 180, h: 60, z: 7,
    data: { stroke: '#0d1a99', lineWidth: 2.2,
      points: Array.from({ length: 40 }, (_, i) => [60 + i * 4.5, 470 + Math.sin(i / 3) * 26]) } },
  { page: 1, type: 'textedit', x: 50, y: 380, w: 240, h: 22, z: 8,
    data: { text: '원본 글자를 덮어쓴 자리', size: 14, color: '#111111', bg: '#eef4ff' } },
  { page: 1, type: 'text', x: 50, y: 320, w: 500, h: 24, z: 9,
    data: { text: '점검 결과 ✕ 불합격 / ✓ 합격  (폰트에 없는 기호는 비슷한 글자로 대체)', size: 12, color: '#444444', padding: 0 } },
];

const text = sanitizeText(annots.map((a) => a.data?.text ?? '').join(''));
const doc = await PDFDocument.create();
doc.registerFontkit(fontkit);
const subset = await subsetFont(fullFont, ` ×√→·?${text}`);
const font = await doc.embedFont(subset, { subset: false });
const page = doc.addPage(A4);
for (const a of annots) await drawAnnotation(page, a, { font, embedImage: async () => null });
const bytes = await doc.save();

await writeFile(url('../sample.pdf'), bytes);

const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
const vp = (await pdf.getPage(1)).getViewport({ scale: 1.5 });
const cv = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
const ctx = cv.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, cv.width, cv.height);
await (await pdf.getPage(1)).render({ canvasContext: ctx, viewport: vp }).promise;
await writeFile(url('../sample.png'), cv.toBuffer('image/png'));

console.log(`서브셋 폰트 ${(subset.length / 1024).toFixed(1)}KB · PDF ${(bytes.length / 1024).toFixed(1)}KB`);
console.log('→ sample.pdf, sample.png 저장');
