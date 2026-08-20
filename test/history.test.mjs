/**
 * 실행 취소 / 다시 실행.
 *
 * 특히 "페이지를 지운 것도 되돌려지는가"와 "저장 후 다시 고치면 저장 필요로 표시되는가"를
 * 확인한다. 페이지를 지우고 경고 없이 창을 닫으면 그대로 날아가기 때문이다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { History } from '../public/js/history.js';

/** main.js 가 쓰는 것과 같은 방식으로 History 를 꾸린다 */
function makeHistory(doc) {
  const h = new History({
    snapshot: () => ({ items: structuredClone(doc.items), bytes: doc.bytes }),
    isSame: (a, b) => a.bytes === b.bytes && JSON.stringify(a.items) === JSON.stringify(b.items),
    restore: async (s) => {
      doc.bytes = s.bytes;
      doc.items = structuredClone(s.items);
    },
  });
  return h;
}

const bytesOf = (label) => new Uint8Array([label.charCodeAt(0)]);

test('주석 편집을 되돌리고 다시 실행한다', async () => {
  const doc = { items: [], bytes: bytesOf('a') };
  const h = makeHistory(doc);

  doc.items.push({ id: 1, type: 'text' });
  assert.equal(h.commit(), true);
  doc.items.push({ id: 2, type: 'stamp' });
  h.commit();
  assert.equal(doc.items.length, 2);

  await h.undo();
  assert.equal(doc.items.length, 1, '한 걸음 되돌려야 한다');
  await h.undo();
  assert.equal(doc.items.length, 0);
  assert.equal(h.canUndo, false);

  await h.redo();
  assert.equal(doc.items.length, 1);
  await h.redo();
  assert.equal(doc.items.length, 2);
  assert.equal(h.canRedo, false);
});

test('바뀐 게 없으면 기록하지 않는다', () => {
  const doc = { items: [{ id: 1 }], bytes: bytesOf('a') };
  const h = makeHistory(doc);
  assert.equal(h.commit(), false);
  assert.equal(h.canUndo, false);
});

test('페이지 삭제도 되돌려진다 — PDF 바이트까지 상태에 들어간다', async () => {
  const original = bytesOf('a');
  const doc = { items: [{ id: 1, page: 3 }], bytes: original };
  const h = makeHistory(doc);

  // 페이지를 지우면 새 바이트가 되고 주석도 옮겨진다
  doc.bytes = bytesOf('b');
  doc.items = [{ id: 1, page: 2 }];
  assert.equal(h.commit(), true, '페이지 작업도 기록되어야 한다');

  await h.undo();
  assert.equal(doc.bytes, original, '원래 PDF로 되돌아가야 한다');
  assert.deepEqual(doc.items, [{ id: 1, page: 3 }], '주석 페이지도 되돌아가야 한다');

  await h.redo();
  assert.deepEqual(doc.items, [{ id: 1, page: 2 }]);
});

test('저장 여부 판단 — 페이지만 바꿔도 "저장 안 됨"이 된다', async () => {
  const doc = { items: [], bytes: bytesOf('a') };
  const h = makeHistory(doc);
  let savedState = h.current;
  const dirty = () => !h.isSame(h.current, savedState);

  assert.equal(dirty(), false, '연 직후에는 저장할 것이 없다');

  // 주석은 그대로 두고 페이지만 바꾼다 (예전 구현이 이걸 놓쳤다)
  doc.bytes = bytesOf('b');
  h.commit();
  assert.equal(dirty(), true, '페이지를 바꿨으면 저장이 필요해야 한다');

  // 되돌리면 다시 깨끗해진다
  await h.undo();
  assert.equal(dirty(), false, '저장 시점으로 되돌아오면 저장할 것이 없다');

  // 저장하면 그 시점이 기준이 된다
  doc.bytes = bytesOf('c');
  h.commit();
  h.reset();
  savedState = h.current;
  assert.equal(dirty(), false);
  assert.equal(h.canUndo, false, '저장 뒤에는 되돌릴 기록이 없다');
});

test('새 편집이 들어오면 다시 실행 기록은 버린다', async () => {
  const doc = { items: [], bytes: bytesOf('a') };
  const h = makeHistory(doc);

  doc.items = [{ id: 1 }];
  h.commit();
  await h.undo();
  assert.equal(h.canRedo, true);

  doc.items = [{ id: 9 }];
  h.commit();
  assert.equal(h.canRedo, false, '되돌린 뒤 새로 고치면 앞으로 갈 수 없다');
});

test('PDF 사본이 무한정 쌓이지 않는다', () => {
  const doc = { items: [], bytes: bytesOf('a') };
  const h = makeHistory(doc);

  // 페이지 작업을 30번 하면 그때마다 새 바이트가 생긴다
  for (let i = 0; i < 30; i++) {
    doc.bytes = new Uint8Array([i]);
    h.commit();
  }

  const copies = new Set([h.current.bytes, ...h.past.map((s) => s.bytes)]);
  assert.ok(copies.size <= 8, `PDF 사본이 ${copies.size}개나 남았다 — 메모리를 너무 먹는다`);
  assert.ok(h.canUndo, '그래도 되돌리기는 가능해야 한다');
});
