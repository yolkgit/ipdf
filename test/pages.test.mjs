/**
 * 페이지 조작 — 순서·삭제·복제가 의도대로 되는지, 그리고 주석이 따라오는지.
 *
 * 페이지를 옮기는 계산은 눈으로 보면 맞는 것 같아도 한 칸씩 어긋나기 쉬워서
 * (빠져나간 페이지만큼 목표 위치를 당겨야 한다) 경우를 촘촘히 따져 둔다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  deletePages, duplicatePages, insertBlankPage, mergePdf, movePage,
  remapAnnotations, reorderPages, rotatePages,
} from '../public/js/editor/pages.js';
import { orderAfterMove } from '../public/js/pagepanel.js';

/** 각 쪽에 번호를 적은 PDF — 순서가 바뀌었는지 글자로 확인할 수 있다 */
async function makePdf(count) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= count; n++) {
    doc.addPage([300, 400]).drawText(`PAGE ${n}`, { x: 40, y: 200, size: 30, font });
  }
  return new Uint8Array(await doc.save());
}

/** 결과 PDF 의 쪽별 글자를 읽어 원본 몇 쪽이었는지 알아낸다 */
async function pageOrder(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const text = (await (await pdf.getPage(i)).getTextContent()).items.map((t) => t.str).join('');
    out.push(Number(/PAGE\s*(\d+)/.exec(text)?.[1] ?? 0));
  }
  return out;
}

// ─────────────────────────────  옮기기 계산  ─────────────────────────────

test('끌어놓기 위치 계산 — 빠져나간 페이지만큼 목표 자리를 당긴다', () => {
  // [1,2,3,4,5] 에서 2쪽을 맨 앞(0)으로
  assert.deepEqual(orderAfterMove(5, [2], 0), [2, 1, 3, 4, 5]);
  // 2쪽을 맨 뒤(5)로
  assert.deepEqual(orderAfterMove(5, [2], 5), [1, 3, 4, 5, 2]);
  // 4쪽을 2쪽 앞(1)으로
  assert.deepEqual(orderAfterMove(5, [4], 1), [1, 4, 2, 3, 5]);
  // 제자리에 놓으면 그대로
  assert.deepEqual(orderAfterMove(5, [3], 2), [1, 2, 3, 4, 5]);
  assert.deepEqual(orderAfterMove(5, [3], 3), [1, 2, 3, 4, 5]);

  // 여러 장을 한꺼번에 — 떨어져 있어도 모아서 들어간다
  assert.deepEqual(orderAfterMove(5, [1, 3], 5), [2, 4, 5, 1, 3]);
  assert.deepEqual(orderAfterMove(5, [2, 4], 0), [2, 4, 1, 3, 5]);
  assert.deepEqual(orderAfterMove(6, [2, 3], 5), [1, 4, 5, 2, 3, 6]);

  // 전부 고른 채로 옮겨도 순서가 유지된다
  assert.deepEqual(orderAfterMove(3, [1, 2, 3], 0), [1, 2, 3]);
  assert.deepEqual(orderAfterMove(3, [1, 2, 3], 3), [1, 2, 3]);
});

// ─────────────────────────────  실제 PDF  ─────────────────────────────

test('순서 바꾸기 — 실제 쪽 내용이 함께 따라간다', async () => {
  const bytes = await makePdf(4);
  const { bytes: out, pageMap } = await reorderPages(bytes, [3, 1, 4, 2]);

  assert.deepEqual(await pageOrder(out), [3, 1, 4, 2], '쪽 내용이 새 순서대로여야 한다');
  assert.deepEqual(pageMap, { 1: 2, 2: 4, 3: 1, 4: 3 }, '주석을 옮길 지도가 맞아야 한다');
});

test('여러 장 삭제 — 남은 쪽 번호가 촘촘히 당겨진다', async () => {
  const bytes = await makePdf(5);
  const { bytes: out, pageMap } = await deletePages(bytes, [2, 4]);

  assert.deepEqual(await pageOrder(out), [1, 3, 5]);
  assert.deepEqual(pageMap, { 1: 1, 2: null, 3: 2, 4: null, 5: 3 });

  // 지워진 쪽의 주석은 버리고 나머지는 새 번호로 옮겨야 한다
  const { items, dropped } = remapAnnotations(
    [{ page: 1, id: 'a' }, { page: 2, id: 'b' }, { page: 5, id: 'c' }], pageMap);
  assert.equal(dropped, 1);
  assert.deepEqual(items.map((i) => [i.id, i.page]), [['a', 1], ['c', 3]]);
});

test('모든 페이지를 지우려 하면 막는다', async () => {
  const bytes = await makePdf(2);
  await assert.rejects(() => deletePages(bytes, [1, 2]), /모든 페이지를 지울 수는 없습니다/);
});

test('복제 — 고른 쪽이 바로 뒤에 하나 더 생긴다', async () => {
  const bytes = await makePdf(3);
  const { bytes: out, pageMap } = await duplicatePages(bytes, [1, 3]);

  assert.deepEqual(await pageOrder(out), [1, 1, 2, 3, 3]);
  // 복제본이 생겨도 주석은 첫 번째 자리를 따라간다
  assert.deepEqual(pageMap, { 1: 1, 2: 3, 3: 4 });
});

test('빈 페이지 넣기 — 옆 페이지와 같은 크기로 들어간다', async () => {
  const bytes = await makePdf(3);
  const { bytes: out, pageMap } = await insertBlankPage(bytes, 2);

  assert.deepEqual(await pageOrder(out), [1, 2, 0, 3], '2쪽 뒤에 빈 쪽(글자 없음)이 와야 한다');
  assert.deepEqual(pageMap, { 1: 1, 2: 2, 3: 4 });

  const doc = await PDFDocument.load(out);
  const { width, height } = doc.getPage(2).getSize();
  assert.equal(Math.round(width), 300);
  assert.equal(Math.round(height), 400);
});

test('회전 — 쪽 순서는 그대로, 각도만 바뀐다', async () => {
  const bytes = await makePdf(3);
  const { bytes: out, pageMap } = await rotatePages(bytes, [2], 90);

  assert.deepEqual(await pageOrder(out), [1, 2, 3]);
  assert.deepEqual(pageMap, { 1: 1, 2: 2, 3: 3 }, '회전은 주석 페이지를 바꾸지 않는다');

  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPage(1).getRotation().angle, 90);
  assert.equal(doc.getPage(0).getRotation().angle, 0);
});

test('병합 — 뒤에 붙어도 앞쪽 페이지 번호는 그대로다', async () => {
  const a = await makePdf(2);
  const b = await makePdf(3);
  const { bytes: out, pageMap, added } = await mergePdf(a, b);

  assert.equal(added, 3);
  assert.deepEqual(await pageOrder(out), [1, 2, 1, 2, 3]);
  assert.deepEqual(pageMap, { 1: 1, 2: 2 }, '기존 주석은 자리를 지켜야 한다');
});

test('한 쪽짜리 문서에서 옮기기를 해도 깨지지 않는다', async () => {
  const bytes = await makePdf(1);
  const { bytes: out } = await movePage(bytes, 1, 1);
  assert.deepEqual(await pageOrder(out), [1]);
});
