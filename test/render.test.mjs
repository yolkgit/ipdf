/**
 * 저장된 PDF가 실제로 "보이는지" 검사한다.
 *
 * 이 파일이 존재하는 이유:
 * 텍스트 추출(getTextContent)만 확인하면 글자가 화면에 전혀 안 나오는 PDF도 통과한다.
 * pdf-lib 의 subset:true 가 CJK 글리프를 깨뜨리는데 ToUnicode 표는 멀쩡히 남기 때문이다
 * (pdf-lib #1232). 그래서 여기서는 반드시 픽셀을 세어 확인한다.
 *
 * 브라우저와 똑같은 코드(public/js/…)를 그대로 불러다 쓴다. WASM 을 어디서 읽는지만 다르다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

import { subsetFont, useHarfbuzz } from '../public/js/fontsubset.js';
import { drawAnnotation, sanitizeText, wrapText } from '../public/js/editor/draw.js';

const url = (p) => new URL(p, import.meta.url);

// 브라우저의 fetch 대신 파일에서 읽어 같은 서브셋 코드를 돌린다
useHarfbuzz(async () => {
  const wasm = await readFile(url('../public/vendor/hb-subset.wasm'));
  const { instance } = await WebAssembly.instantiate(wasm);
  return instance.exports;
});

const fullFont = await readFile(url('../public/fonts/NotoSansKR-VF.ttf'));

const A4 = [595.28, 841.89];
const SCALE = 2;

/** 주석을 그린 A4 한 장을 만들어 픽셀까지 얻는다 */
async function renderWith(annotations) {
  const text = sanitizeText(annotations.map((a) => a.data?.text ?? '').join(''));
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);

  const font = text.trim()
    ? await doc.embedFont(await subsetFont(fullFont, ` ×√→·?${text}`), { subset: false })
    : null;

  const page = doc.addPage(A4);
  for (const a of annotations) await drawAnnotation(page, a, { font, embedImage: async () => null });
  const bytes = await doc.save();

  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const vp = (await pdf.getPage(1)).getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await (await pdf.getPage(1)).render({ canvasContext: ctx, viewport: vp }).promise;

  return { bytes, canvas, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

/**
 * PDF 좌표 사각형 안에서 "흰색이 아닌" 픽셀 수 (PDF는 좌하단, 화면은 좌상단 원점).
 * 형광펜처럼 연한 색도 잡아야 하므로 어두운 픽셀만 세면 안 된다
 * (연노랑 #ffe957 를 50%로 칠하면 255,244,171 이라 '어둡다' 기준을 통과하지 못한다).
 */
function inkIn({ canvas, data }, { x, y, w, h }) {
  const x0 = Math.max(0, Math.floor(x * SCALE));
  const x1 = Math.min(canvas.width, Math.ceil((x + w) * SCALE));
  const y0 = Math.max(0, Math.floor((A4[1] - y - h) * SCALE));
  const y1 = Math.min(canvas.height, Math.ceil((A4[1] - y) * SCALE));

  let ink = 0;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = (py * canvas.width + px) * 4;
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) ink++;
    }
  }
  return ink;
}

const textAnnot = ({ data, ...rest }) => ({
  page: 1, type: 'text', rotation: 0, z: 0,
  ...rest,
  data: { size: 20, color: '#000000', padding: 0, ...data },
});

// ─────────────────────────────  테스트  ─────────────────────────────

test('한글·한자·기호가 한 글자도 빠짐없이 그려진다', async () => {
  const CHARS = [...'가나다결재한글決裁稟議支出㎡℃￦※○△±0Aa뷁쒫쭗핡'];
  const CELL = 26;
  const annots = CHARS.map((ch, i) =>
    textAnnot({ x: 30 + (i % 18) * CELL, y: 700 - Math.floor(i / 18) * CELL, w: CELL, h: CELL, z: i, data: { text: ch } }));

  const img = await renderWith(annots);
  const blank = CHARS.filter((ch, i) =>
    inkIn(img, { x: 30 + (i % 18) * CELL, y: 700 - Math.floor(i / 18) * CELL, w: CELL, h: CELL }) < 20);

  assert.deepEqual(blank, [], `화면에 안 나오는 글자: ${blank.join(' ')}`);
});

test('폰트에 없는 글자(✕ ✓)는 비슷한 글자로 바뀌어 빈칸이 되지 않는다', async () => {
  const box = { x: 40, y: 600, w: 300, h: 40 };
  const img = await renderWith([textAnnot({ ...box, data: { text: '점검 ✕ 불합격 ✓ 합격' } })]);
  assert.ok(inkIn(img, box) > 800, '대체 글자가 그려지지 않았다');

  const pdf = await getDocument({ data: new Uint8Array(img.bytes), useSystemFonts: false }).promise;
  const out = (await (await pdf.getPage(1)).getTextContent()).items.map((i) => i.str).join('');
  assert.ok(out.includes('×'), '✕ 는 × 로 바뀌어야 한다');
  assert.ok(out.includes('√'), '✓ 는 √ 로 바뀌어야 한다');
});

test('서브셋 크기가 글자 수에 비례한다 — 폰트를 통째로 넣고 있지 않다', async () => {
  const few = await subsetFont(fullFont, '가나다');
  const many = await subsetFont(fullFont, Array.from({ length: 200 }, (_, i) => String.fromCharCode(0xac00 + i * 13)).join(''));

  assert.ok(few.length < 8 * 1024, `3글자 서브셋이 너무 크다 (${(few.length / 1024).toFixed(0)}KB)`);
  assert.ok(many.length > few.length, '글자가 늘면 서브셋도 커져야 한다');
  assert.ok(many.length < 400 * 1024, `200글자 서브셋이 너무 크다 (${(many.length / 1024).toFixed(0)}KB)`);
  assert.ok(fullFont.length > 5 * 1024 * 1024, '원본 폰트를 제대로 읽지 못했다');
});

test('좁은 상자에서 한글이 줄바꿈되고, 넘치면 잘린다', async () => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const text = '아주 긴 한글 문장을 좁은 상자에 넣어 줄바꿈이 제대로 되는지 확인한다.';
  const font = await doc.embedFont(await subsetFont(fullFont, ` ${text}`), { subset: false });

  const lines = wrapText(text, font, 11, 120);
  assert.ok(lines.length >= 3, `줄바꿈이 일어나야 한다 (${lines.length}줄)`);
  for (const line of lines) {
    assert.ok(font.widthOfTextAtSize(line, 11) <= 121, `줄이 상자를 넘친다: "${line}"`);
  }

  const box = { x: 40, y: 600, w: 120, h: 40 };
  const img = await renderWith([textAnnot({ ...box, data: { text, size: 11 } })]);
  assert.ok(inkIn(img, box) > 300, '좁은 상자에도 글자가 그려져야 한다');
  // 상자 바깥으로 새지 않아야 한다
  assert.equal(inkIn(img, { x: 170, y: 600, w: 200, h: 40 }), 0, '글자가 상자 밖으로 넘쳤다');
});

test('도형·형광펜·화살표가 제자리에 그려진다', async () => {
  const img = await renderWith([
    { page: 1, type: 'highlight', x: 40, y: 700, w: 200, h: 18, z: 0, data: { color: '#ffe957', opacity: 0.5 } },
    { page: 1, type: 'rect', x: 40, y: 600, w: 120, h: 60, z: 1, data: { stroke: '#d32f2f', lineWidth: 2 } },
    { page: 1, type: 'arrow', x: 300, y: 600, w: 120, h: 60, z: 2, data: { stroke: '#1565c0', lineWidth: 2 } },
  ]);

  assert.ok(inkIn(img, { x: 40, y: 700, w: 200, h: 18 }) > 10000, '형광펜이 칠해지지 않았다');
  assert.ok(inkIn(img, { x: 38, y: 598, w: 124, h: 64 }) > 400, '사각형 테두리가 안 보인다');
  assert.equal(inkIn(img, { x: 70, y: 620, w: 60, h: 20 }), 0, '사각형 안은 비어 있어야 한다');
  assert.ok(inkIn(img, { x: 295, y: 595, w: 140, h: 75 }) > 300, '화살표가 안 보인다');
});

test('원본 글자 덮어쓰기 — 배경으로 덮고 새 글자를 얹는다', async () => {
  const box = { x: 40, y: 600, w: 200, h: 22 };
  const img = await renderWith([
    { page: 1, type: 'textedit', ...box, z: 0,
      data: { text: '2026년 8월 19일', size: 14, color: '#000000', bg: '#ffffff' } },
  ]);
  assert.ok(inkIn(img, box) > 300, '새 글자가 그려지지 않았다');
});

test('띄어쓰기 폭이 정상이다 — 예상한 자리에 그려진다', async () => {
  // 한때 한글 사이의 공백이 GSUB 로 다른 글리프로 바뀌어, pdf-lib 이 그 폭을 못 넣고
  // 기본폭 1em 이 적용되는 바람에 띄어쓰기가 한 글자만큼 벌어진 적이 있다.
  // 글자 추출로는 멀쩡해 보여서 픽셀로만 잡히는 종류의 버그다.
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await subsetFont(fullFont, ' 가나다'), { subset: false });

  const size = 40;
  const withSpace = font.widthOfTextAtSize('가 가', size);
  const noSpace = font.widthOfTextAtSize('가가', size);
  const spaceWidth = withSpace - noSpace;
  assert.ok(spaceWidth > 0 && spaceWidth < size * 0.5,
    `공백 폭이 이상하다: ${spaceWidth.toFixed(1)}pt (글자 크기 ${size}pt)`);

  // 실제로 그려 봤을 때도 예상 폭 안에 들어와야 한다
  const box = { x: 40, y: 600, w: 400, h: 60 };
  const img = await renderWith([textAnnot({ ...box, data: { text: '가 가', size, padding: 0 } })]);

  let minX = Infinity, maxX = -Infinity;
  for (let py = 0; py < img.canvas.height; py++) {
    for (let px = 0; px < img.canvas.width; px++) {
      const i = (py * img.canvas.width + px) * 4;
      if (img.data[i] < 200) { minX = Math.min(minX, px); maxX = Math.max(maxX, px); }
    }
  }
  const renderedWidth = (maxX - minX) / SCALE;
  assert.ok(renderedWidth <= withSpace + 2,
    `그려진 폭(${renderedWidth.toFixed(1)}pt)이 예상(${withSpace.toFixed(1)}pt)보다 넓다 — 공백이 벌어졌다`);
});

test('서명·도장 이미지가 여러 개 찍힌다', async () => {
  // 색이 다른 정사각형 PNG 두 장으로 서로 다른 도장을 흉내낸다
  const png = (r, g, b) => {
    const c = createCanvas(80, 80);
    const ctx = c.getContext('2d');
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, 0, 80, 80);
    return `data:image/png;base64,${c.toBuffer('image/png').toString('base64')}`;
  };

  const 도장A = { x: 60, y: 700, w: 48, h: 48 };
  const 도장B = { x: 200, y: 700, w: 48, h: 48 };
  const 서명 = { x: 60, y: 600, w: 90, h: 34 };

  const doc = await PDFDocument.create();
  const page = doc.addPage(A4);
  const embedImage = async (src) => {
    const b64 = /^data:image\/png;base64,(.+)$/.exec(src)?.[1];
    return b64 ? doc.embedPng(Buffer.from(b64, 'base64')) : null;
  };

  const annots = [
    { page: 1, type: 'stamp', ...도장A, z: 0, data: { dataUrl: png(192, 39, 28), name: '회사 인감' } },
    { page: 1, type: 'stamp', ...도장B, z: 1, data: { dataUrl: png(21, 101, 192), name: '경리부 도장' } },
    { page: 1, type: 'sign', ...서명, z: 2, data: { dataUrl: png(17, 17, 17), name: '내 사인' } },
  ];
  for (const a of annots) await drawAnnotation(page, a, { font: null, embedImage });

  const bytes = await doc.save();
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const vp = (await pdf.getPage(1)).getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await (await pdf.getPage(1)).render({ canvasContext: ctx, viewport: vp }).promise;
  const img = { canvas, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };

  for (const [label, box] of [['도장A', 도장A], ['도장B', 도장B], ['서명', 서명]]) {
    assert.ok(inkIn(img, box) > 1000, `${label} 이 찍히지 않았다`);
  }

  // 색이 서로 달라야 한다 — 같은 이미지를 재사용하고 있지 않은지 확인
  const colorAt = ({ x, y, w, h }) => {
    const px = Math.round((x + w / 2) * SCALE);
    const py = Math.round((A4[1] - y - h / 2) * SCALE);
    const i = (py * canvas.width + px) * 4;
    return `${img.data[i]},${img.data[i + 1]},${img.data[i + 2]}`;
  };
  assert.notEqual(colorAt(도장A), colorAt(도장B), '두 도장이 같은 그림으로 찍혔다');
});

test('회전 — 모든 종류가 가운데를 축으로 같은 방향으로 돈다', async () => {
  // pdf-lib 은 이미지·사각형·글자를 좌하단 기준으로 돌린다. 사람은 가운데 기준을 기대하므로
  // draw.js 가 자리를 보정한다. 보정이 틀어지면 화면에서 본 위치와 저장 결과가 어긋난다.
  const BOX = { x: 150, y: 170, w: 100, h: 60 };
  const CENTER = { x: BOX.x + BOX.w / 2, y: BOX.y + BOX.h / 2 };
  const DEG = 30;

  const png = (() => {
    const c = createCanvas(100, 60);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#c0271c';
    ctx.fillRect(0, 0, 25, 15); // 왼쪽 위 구석만 칠해 방향을 알아본다
    return c.toBuffer('image/png');
  })();

  /** 잉크의 무게중심 (PDF 좌표) */
  const inkCenter = async (annots) => {
    const text = sanitizeText(annots.map((a) => a.data?.text ?? '').join(''));
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = text.trim()
      ? await doc.embedFont(await subsetFont(fullFont, ` ${text}`), { subset: false })
      : null;
    const page = doc.addPage(A4);
    for (const a of annots) {
      await drawAnnotation(page, a, { font, embedImage: async () => doc.embedPng(png) });
    }
    const pdf = await getDocument({ data: new Uint8Array(await doc.save()), useSystemFonts: false }).promise;
    const vp = (await pdf.getPage(1)).getViewport({ scale: SCALE });
    const cv = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    await (await pdf.getPage(1)).render({ canvasContext: ctx, viewport: vp }).promise;
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;

    let sx = 0, sy = 0, n = 0;
    for (let py = 0; py < cv.height; py++) {
      for (let px = 0; px < cv.width; px++) {
        const i = (py * cv.width + px) * 4;
        if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) { sx += px; sy += py; n++; }
      }
    }
    assert.ok(n > 0, '잉크가 하나도 없다');
    return { x: sx / n / SCALE, y: (cv.height - sy / n) / SCALE };
  };

  const CASES = {
    이미지: (deg) => [{ page: 1, type: 'stamp', ...BOX, rotation: deg, z: 0, data: { dataUrl: 'x' } }],
    텍스트: (deg) => [{ page: 1, type: 'text', ...BOX, rotation: deg, z: 0,
      data: { text: '■', size: 20, color: '#c0271c', padding: 0 } }],
    손글씨: (deg) => [{ page: 1, type: 'ink', ...BOX, rotation: deg, z: 0,
      data: { stroke: '#c0271c', lineWidth: 6,
        points: [[BOX.x + 8, BOX.y + BOX.h - 8], [BOX.x + 28, BOX.y + BOX.h - 8]] } }],
    형광펜: (deg) => [{ page: 1, type: 'highlight', ...BOX, rotation: deg, z: 0,
      data: { color: '#ffe957', opacity: 1 } }],
    타원: (deg) => [{ page: 1, type: 'ellipse', ...BOX, rotation: deg, z: 0,
      data: { stroke: '#c0271c', lineWidth: 3 } }],
  };

  for (const [name, build] of Object.entries(CASES)) {
    const at0 = await inkCenter(build(0));
    const turned = await inkCenter(build(DEG));

    // 0°일 때의 위치를 가운데 축으로 "화면 시계방향" DEG 만큼 돌린 예상값
    const rad = (-DEG * Math.PI) / 180; // 화면 시계 → PDF 반시계
    const dx = at0.x - CENTER.x;
    const dy = at0.y - CENTER.y;
    const want = {
      x: CENTER.x + dx * Math.cos(rad) - dy * Math.sin(rad),
      y: CENTER.y + dx * Math.sin(rad) + dy * Math.cos(rad),
    };
    const off = Math.hypot(turned.x - want.x, turned.y - want.y);
    assert.ok(off < 3, `${name}: 회전 결과가 ${off.toFixed(1)}pt 어긋났다 ` +
      `(예상 ${want.x.toFixed(0)},${want.y.toFixed(0)} / 실제 ${turned.x.toFixed(0)},${turned.y.toFixed(0)})`);
  }
});

test('도장 크기(mm)가 PDF 단위(pt)로 정확히 환산된다', async () => {
  const { DEFAULT_WIDTH_MM, MAX_WIDTH_MM, MIN_WIDTH_MM, clampWidthMm, mmToPt, ptToMm, widthMmOf } =
    await import('../public/js/stamplib.js');

  // A4 가로가 210mm = 595.28pt 라는 사실로 환산이 맞는지 본다
  assert.ok(Math.abs(mmToPt(210) - 595.28) < 0.1, 'mm→pt 환산이 틀렸다');
  assert.ok(Math.abs(ptToMm(mmToPt(18)) - 18) < 1e-9, '되돌리면 같은 값이어야 한다');

  // 흔한 도장 크기가 상식적인 pt 로 나오는지
  assert.ok(Math.abs(mmToPt(18) - 51.02) < 0.1, '18mm 도장은 약 51pt');

  assert.equal(clampWidthMm(999, 'stamp'), MAX_WIDTH_MM, '너무 큰 값은 잘라야 한다');
  assert.equal(clampWidthMm(0.1, 'stamp'), MIN_WIDTH_MM, '너무 작은 값은 잘라야 한다');
  assert.equal(clampWidthMm('abc', 'stamp'), DEFAULT_WIDTH_MM.stamp, '숫자가 아니면 기본값');
  assert.equal(clampWidthMm(undefined, 'sign'), DEFAULT_WIDTH_MM.sign);

  // 크기를 정하기 전에 등록해 둔 것도 기본값으로 채워져야 한다
  assert.equal(widthMmOf({ kind: 'stamp' }), DEFAULT_WIDTH_MM.stamp);
  assert.equal(widthMmOf({ kind: 'sign', widthMm: 25 }), 25);
});

test('주석이 없으면 폰트를 넣지 않는다 — 빈 저장은 가벼워야 한다', async () => {
  const { bytes } = await renderWith([]);
  assert.ok(bytes.length < 3000, `주석 없는 PDF가 너무 크다 (${bytes.length}바이트)`);
});
