/**
 * 최종본이 실제로 "보이는지" 검사한다.
 *
 * 이 파일이 존재하는 이유: 텍스트 추출(getTextContent)만 확인하면 글자가 화면에
 * 전혀 안 나오는 PDF도 통과한다. pdf-lib 의 subset:true 가 CJK 글리프를 깨뜨리는데
 * ToUnicode 표는 멀쩡히 남기 때문이다 (pdf-lib #1232).
 * 그래서 여기서는 반드시 픽셀을 세어 확인한다.
 */
import './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { db, makeDoc, makeUser, reload } from './helpers.mjs';
import { act, setLine, submit } from '../server/workflow.js';
import { buildFlattenedPdf } from '../server/finalize.js';
import { originalFileOf } from '../server/storage.js';
import { ANNOT } from '../shared/constants.mjs';

const SCALE = 2;

/** PDF 한 쪽을 렌더해서 픽셀 데이터를 돌려준다 */
async function renderPage(bytes, pageNo = 1) {
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const page = await pdf.getPage(pageNo);
  const viewport = page.getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return { canvas, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

/** PDF 좌표 사각형 안의 어두운 픽셀 수 (PDF는 좌하단, 화면은 좌상단 원점) */
function inkIn({ canvas, data }, { x, y, w, h }, pageHeightPt) {
  const x0 = Math.max(0, Math.floor(x * SCALE));
  const x1 = Math.min(canvas.width, Math.ceil((x + w) * SCALE));
  const y0 = Math.max(0, Math.floor((pageHeightPt - y - h) * SCALE));
  const y1 = Math.min(canvas.height, Math.ceil((pageHeightPt - y) * SCALE));

  let ink = 0;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = (py * canvas.width + px) * 4;
      if (data[i] < 170 || data[i + 1] < 170 || data[i + 2] < 170) ink++;
    }
  }
  return ink;
}

function addAnnotation(doc, author, overrides) {
  const file = originalFileOf(doc.id);
  const a = { page: 1, type: ANNOT.TEXT, x: 60, y: 400, w: 400, h: 60, rotation: 0, z: 0, data: {}, ...overrides };
  db.prepare(
    `INSERT INTO annotations (doc_id, file_id, page, type, x, y, w, h, rotation, z, data_json, author_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(doc.id, file.id, a.page, a.type, a.x, a.y, a.w, a.h, a.rotation, a.z, JSON.stringify(a.data), author.id);
  return a;
}

const A4_H = 841.89;

test('한글·한자·기호 주석이 실제로 그려진다 (빈칸이 아니다)', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  const box = { x: 60, y: 400, w: 420, h: 60 };
  addAnnotation(doc, kim, {
    ...box,
    data: { text: '생산량 1,250㎡ 배합온도 165℃ 決裁 요청 뷁쒫', size: 16, color: '#000000' },
  });

  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);

  const img = await renderPage(await buildFlattenedPdf(doc.id, { includeApprovalBox: false }));
  const ink = inkIn(img, box, A4_H);

  // 글자 30여 자를 16pt로 그렸으면 최소 수천 픽셀은 찍혀야 한다.
  // subset 버그가 재발하면 이 값이 0에 가까워진다.
  assert.ok(ink > 1500, `주석 글자가 거의 그려지지 않았다 (잉크 픽셀 ${ink}). 폰트 임베딩을 확인하라.`);
});

test('글자마다 실제로 렌더되는지 — 한 글자도 빠지지 않는다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  const CHARS = [...'가결재전한자決裁稟議㎡℃￦0Aa뷁'];
  const CELL = 30;
  CHARS.forEach((ch, i) => {
    addAnnotation(doc, kim, {
      x: 50 + i * CELL, y: 300, w: CELL, h: CELL, z: i,
      data: { text: ch, size: 20, color: '#000000', padding: 0 },
    });
  });

  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);

  const img = await renderPage(await buildFlattenedPdf(doc.id, { includeApprovalBox: false }));
  const blank = CHARS.filter((ch, i) =>
    inkIn(img, { x: 50 + i * CELL, y: 300, w: CELL, h: CELL }, A4_H) < 20);

  assert.deepEqual(blank, [], `다음 글자가 화면에 안 나온다: ${blank.join(' ')}`);
});

test('결재란의 직급·이름·전결 표시가 그려진다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const park = makeUser('박부장', '부장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, [
    { approverId: lee.id, stepNo: 1, kind: 'approve' },
    { approverId: park.id, stepNo: 2, kind: 'approve', canArbitrate: true },
  ]);
  submit(doc, kim);
  act(reload(doc), lee, 'approve');
  act(reload(doc), park, 'arbitrate', '전결');

  const img = await renderPage(await buildFlattenedPdf(doc.id, { includeApprovalBox: true }));

  // 결재란은 우측 상단 (A4 595×842 기준 대략 x>380, y>720)
  const ink = inkIn(img, { x: 380, y: 720, w: 200, h: 110 }, A4_H);
  assert.ok(ink > 400, `결재란이 비어 있다 (잉크 픽셀 ${ink})`);
});

test('최종본 파일 크기가 합리적이다 — 폰트를 통째로 넣고 있지 않다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);
  addAnnotation(doc, kim, { data: { text: '간단한 결재 요청입니다.', size: 12 } });

  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);

  const bytes = await buildFlattenedPdf(doc.id, {});
  const kb = bytes.length / 1024;
  // 서브셋이 동작하면 수십 KB. 실패해 전체 폰트(5.3MB)가 들어가면 여기서 걸린다.
  assert.ok(kb < 900, `최종본이 너무 크다 (${kb.toFixed(0)}KB) — 폰트 서브셋이 동작하지 않는 것 같다.`);
});
