/**
 * 한글 폰트 임베딩 진단 — 반드시 "실제로 그려지는지"까지 본다.
 *
 * 텍스트 추출(getTextContent)만으로는 부족하다. ToUnicode 표만 맞으면 추출은 되지만
 * 글리프 외곽선이 깨져 화면에는 아무것도 안 나올 수 있다. (pdf-lib #1232)
 * 그래서 각 글자를 따로 렌더해 잉크 픽셀이 있는지 센다.
 */
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const CANDIDATES = process.argv.slice(2).length
  ? process.argv.slice(2).map((p) => [p.split(/[\\/]/).pop(), p])
  : [
      ['NotoSansKR-VF', 'assets/fonts/NotoSansKR-VF.ttf'],
      ['NanumGothic', 'data/NanumGothic-Regular.ttf'],
    ];

// 한 글자씩 격자로 찍어 어떤 글자가 안 나오는지 정확히 짚는다
const SAMPLE = [
  ...'가나다라마바사아자차카타파하',
  ...'결재기안상신반려전결합의참조',
  ...'뷁뛝쒫쭗핡',
  ...'決裁稟議支出書休暇願代表理事',
  ...'㎡℃※○△￦±',
  ...'ABCabc0123',
];

const COLS = 10;
const CELL = 28;
const PAD = 10;

for (const [label, rel] of CANDIDATES) {
  let bytes;
  try {
    bytes = await readFile(new URL(`../${rel}`, import.meta.url));
  } catch {
    console.log(`\n=== ${label} === 파일 없음 (${rel}) — 건너뜀`);
    continue;
  }

  for (const subset of [true, false]) {
    let out;
    try {
      const doc = await PDFDocument.create();
      doc.registerFontkit(fontkit);
      const font = await doc.embedFont(bytes, { subset });
      const rows = Math.ceil(SAMPLE.length / COLS);
      const page = doc.addPage([PAD * 2 + COLS * CELL, PAD * 2 + rows * CELL]);

      SAMPLE.forEach((ch, i) => {
        const cx = PAD + (i % COLS) * CELL;
        const cy = PAD + (rows - 1 - Math.floor(i / COLS)) * CELL;
        try {
          page.drawText(ch, { x: cx + 4, y: cy + 6, size: 18, font, color: rgb(0, 0, 0) });
        } catch { /* 이 글자는 폰트가 아예 거부 */ }
      });
      out = await doc.save();
    } catch (e) {
      console.log(`\n=== ${label} / subset:${subset} === 임베딩 실패: ${e.message}`);
      continue;
    }

    // 렌더해서 칸마다 잉크가 있는지 확인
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
    const rows = Math.ceil(SAMPLE.length / COLS);
    const blank = [];

    SAMPLE.forEach((ch, i) => {
      const col = i % COLS;
      const row = Math.floor(i / COLS);
      const x0 = Math.round((PAD + col * CELL) * scale);
      const y0 = Math.round((PAD + row * CELL) * scale); // 화면 y는 위에서부터
      let ink = 0;
      for (let y = y0; y < y0 + CELL * scale && y < canvas.height; y++) {
        for (let x = x0; x < x0 + CELL * scale && x < canvas.width; x++) {
          if (img[(y * canvas.width + x) * 4] < 160) ink++;
        }
      }
      if (ink < 6) blank.push(ch);
    });

    const ok = SAMPLE.length - blank.length;
    console.log(`\n=== ${label} / subset:${subset} ===`);
    console.log(`  파일 ${(out.length / 1024).toFixed(0)}KB`);
    console.log(`  그려짐 ${ok}/${SAMPLE.length}`);
    console.log(`  안 그려짐: ${blank.length ? blank.join(' ') : '없음 ✅'}`);
  }
}
