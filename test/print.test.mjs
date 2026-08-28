/**
 * 인쇄본 검증.
 *
 * 인쇄는 화면을 찍어 내보내지 않고, 저장할 때와 똑같이 buildPdf 로 PDF를 만들어 그걸 인쇄한다.
 * 그래서 여기서 확인할 것은 딱 두 가지다 —
 *   ① 용지 크기가 원본 그대로인가 (인쇄 배율이 어긋나면 안 된다)
 *   ② 도장·서명·수정이 인쇄본에 실제로 그려져 있는가
 *
 * ②는 반드시 픽셀을 세어 확인한다. 객체가 들어 있는지만 보면
 * 화면에 아무것도 안 나오는 PDF도 통과한다 (render.test.mjs 머리말 참고).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

import { useFullFont, useHarfbuzz } from '../public/js/fontsubset.js';
import { buildPdf } from '../public/js/editor/export.js';
import { ANNOT } from '../public/js/constants.js';

const url = (p) => new URL(p, import.meta.url);

useHarfbuzz(async () => {
  const wasm = await readFile(url('../public/vendor/hb-subset.wasm'));
  const { instance } = await WebAssembly.instantiate(wasm);
  return instance.exports;
});
useFullFont(async () => {
  const buf = await readFile(url('../public/fonts/NotoSansKR-VF.ttf'));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

// buildPdf 는 브라우저 전역 fontkit 을 쓴다
globalThis.fontkit ??= fontkit;

const A4 = [595.28, 841.89];
const LETTER = [612, 792];
const SCALE = 2;

/** 빨간 사각형이 든 작은 PNG — 도장 대신 쓴다 */
const REDDOT =
  'data:image/png;base64,' +
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKklEQVR42mP8z8Dwn4GKgHFUw' +
  '6iGUQ2jGkY1jGoY1TCqYVTDqIZBoAEAaokP4a5kJ2cAAAAASUVORK5CYII=';

/** 지정한 크기의 원본 PDF 한 장 (내용이 있어야 실제 문서와 비슷하다) */
async function makeSource(size) {
  const doc = await PDFDocument.create();
  const page = doc.addPage(size);
  page.drawRectangle({
    x: 40, y: size[1] - 90, width: size[0] - 80, height: 30, color: rgb(0.85, 0.88, 0.93),
  });
  return doc.save();
}

/** PDF를 그려 픽셀과 페이지 크기를 얻는다 */
async function render(bytes) {
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const page = await pdf.getPage(1);
  const vp = page.getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  const [, , w, h] = page.view; // PDF 자체가 말하는 용지 크기
  return {
    canvas,
    size: { w, h },
    data: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
  };
}

/** PDF 좌표 사각형 안의 "흰색이 아닌" 픽셀 수 (PDF는 좌하단, 화면은 좌상단 원점) */
function inkIn({ canvas, data, size }, { x, y, w, h }) {
  const x0 = Math.max(0, Math.floor(x * SCALE));
  const x1 = Math.min(canvas.width, Math.ceil((x + w) * SCALE));
  const y0 = Math.max(0, Math.floor((size.h - y - h) * SCALE));
  const y1 = Math.min(canvas.height, Math.ceil((size.h - y) * SCALE));

  let n = 0;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = (py * canvas.width + px) * 4;
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) n++;
    }
  }
  return n;
}

test('인쇄본의 용지 크기가 원본과 같다 — A4도 Letter도 그대로', async () => {
  for (const [name, size] of [['A4', A4], ['Letter', LETTER]]) {
    const src = await makeSource(size);
    const printed = await buildPdf(src, [
      { page: 1, type: ANNOT.STAMP, x: 400, y: 100, w: 80, h: 80, data: { src: REDDOT } },
    ]);

    const out = await render(printed);
    assert.ok(
      Math.abs(out.size.w - size[0]) < 0.01 && Math.abs(out.size.h - size[1]) < 0.01,
      `${name}: 용지가 ${size[0]}×${size[1]} 여야 하는데 ${out.size.w}×${out.size.h} 로 나왔다`,
    );
  }
});

test('인쇄본에 도장·서명·글자·원본수정이 모두 그려진다', async () => {
  const src = await makeSource(A4);
  const spots = {
    stamp: { x: 420, y: 120, w: 70, h: 70 },
    sign: { x: 300, y: 120, w: 70, h: 40 },
    text: { x: 60, y: 500, w: 220, h: 40 },
    edit: { x: 60, y: 400, w: 220, h: 24 },
  };

  const before = await render(src);
  for (const [what, box] of Object.entries(spots)) {
    assert.equal(inkIn(before, box), 0, `원본의 ${what} 자리는 비어 있어야 한다`);
  }

  const printed = await buildPdf(src, [
    { page: 1, type: ANNOT.STAMP, ...spots.stamp, data: { src: REDDOT } },
    { page: 1, type: ANNOT.SIGN, ...spots.sign, data: { src: REDDOT } },
    { page: 1, type: ANNOT.TEXT, ...spots.text, data: { text: '결재 완료', size: 18, color: '#111111' } },
    {
      page: 1, type: ANNOT.TEXTEDIT, ...spots.edit,
      data: { text: '고친 금액 1,200원', size: 12, color: '#111111', bg: '#ffffff' },
    },
  ]);

  const after = await render(printed);
  for (const [what, box] of Object.entries(spots)) {
    assert.ok(inkIn(after, box) > 40, `인쇄본에 ${what} 이(가) 그려지지 않았다`);
  }
});

test('인쇄본은 원본을 건드리지 않는다 — 페이지 수가 유지된다', async () => {
  const doc = await PDFDocument.create();
  doc.addPage(A4);
  doc.addPage(A4);
  doc.addPage(A4);
  const src = await doc.save();

  const printed = await buildPdf(src, [
    { page: 2, type: ANNOT.STAMP, x: 100, y: 100, w: 60, h: 60, data: { src: REDDOT } },
  ]);

  const out = await getDocument({ data: new Uint8Array(printed) }).promise;
  assert.equal(out.numPages, 3);
});
