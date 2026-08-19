// harfbuzz 서브셋터(subset-font)로 미리 잘라낸 폰트가 제대로 그려지는지 확인한다.
import { readFile } from 'node:fs/promises';
import subsetFont from 'subset-font';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const SAMPLE = [
  ...'가나다라마바사아자차카타파하',
  ...'결재기안상신반려전결합의참조',
  ...'뷁뛝쒫쭗핡',
  ...'決裁稟議支出書休暇願代表理事',
  ...'㎡℃※○△￦±',
  ...'ABCabc0123',
];
const COLS = 10, CELL = 28, PAD = 10;

const full = await readFile(new URL('../assets/fonts/NotoSansKR-VF.ttf', import.meta.url));

for (const format of ['truetype', 'woff2']) {
  let bytes;
  const t0 = process.hrtime.bigint();
  try {
    bytes = await subsetFont(full, SAMPLE.join(''), { targetFormat: format });
  } catch (e) {
    console.log(`\n=== subset-font(${format}) === 실패: ${e.message}`);
    continue;
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;

  let out;
  try {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(bytes, { subset: false });
    const rows = Math.ceil(SAMPLE.length / COLS);
    const page = doc.addPage([PAD * 2 + COLS * CELL, PAD * 2 + rows * CELL]);
    SAMPLE.forEach((ch, i) => {
      const cx = PAD + (i % COLS) * CELL;
      const cy = PAD + (rows - 1 - Math.floor(i / COLS)) * CELL;
      try { page.drawText(ch, { x: cx + 4, y: cy + 6, size: 18, font, color: rgb(0, 0, 0) }); } catch {}
    });
    out = await doc.save();
  } catch (e) {
    console.log(`\n=== subset-font(${format}) === pdf-lib 임베딩 실패: ${e.message}`);
    continue;
  }

  const pdf = await getDocument({ data: new Uint8Array(out), useSystemFonts: false }).promise;
  const page1 = await pdf.getPage(1);
  const scale = 2;
  const vp = page1.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page1.render({ canvasContext: ctx, viewport: vp }).promise;

  const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const blank = [];
  SAMPLE.forEach((ch, i) => {
    const x0 = Math.round((PAD + (i % COLS) * CELL) * scale);
    const y0 = Math.round((PAD + Math.floor(i / COLS) * CELL) * scale);
    let ink = 0;
    for (let y = y0; y < y0 + CELL * scale && y < canvas.height; y++) {
      for (let x = x0; x < x0 + CELL * scale && x < canvas.width; x++) {
        if (img[(y * canvas.width + x) * 4] < 160) ink++;
      }
    }
    if (ink < 6) blank.push(ch);
  });

  console.log(`\n=== subset-font(${format}) + pdf-lib subset:false ===`);
  console.log(`  서브셋 폰트 ${(bytes.length / 1024).toFixed(1)}KB  (${ms.toFixed(0)}ms)`);
  console.log(`  PDF ${(out.length / 1024).toFixed(0)}KB`);
  console.log(`  그려짐 ${SAMPLE.length - blank.length}/${SAMPLE.length}`);
  console.log(`  안 그려짐: ${blank.length ? blank.join(' ') : '없음 ✅'}`);
}
