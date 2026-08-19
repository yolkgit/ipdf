/**
 * 최종본 PDF 생성 검증.
 * 계획 단계에서 최대 리스크로 잡았던 "한글이 깨지지 않는가"를 매 실행마다 확인한다.
 */
import './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { db, makeDoc, makeUser, reload } from './helpers.mjs';
import { act, setLine, submit } from '../server/workflow.js';
import { buildFlattenedPdf, finalizeDocument } from '../server/finalize.js';
import { originalFileOf, sha256 } from '../server/storage.js';
import { ANNOT } from '../shared/constants.mjs';

/** PDF 바이트에서 페이지별 텍스트를 뽑는다 */
async function textOf(bytes) {
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => it.str).join(''));
  }
  return { pages, all: pages.join('\n'), numPages: pdf.numPages };
}

function addAnnotation(doc, author, overrides) {
  const file = originalFileOf(doc.id);
  const base = { page: 1, type: ANNOT.TEXT, x: 60, y: 400, w: 400, h: 120, rotation: 0, z: 0, data: {} };
  const a = { ...base, ...overrides };
  db.prepare(
    `INSERT INTO annotations (doc_id, file_id, page, type, x, y, w, h, rotation, z, data_json, author_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(doc.id, file.id, a.page, a.type, a.x, a.y, a.w, a.h, a.rotation, a.z, JSON.stringify(a.data), author.id);
}

test('최종본에 한글·한자·기호가 깨지지 않고 들어간다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim, '생산실적 보고');

  const 본문 = '검토 의견: 생산량 1,250㎡, 배합온도 165℃ 로 決裁 요청드립니다.';
  addAnnotation(doc, kim, { data: { text: 본문, size: 12, color: '#111111' } });

  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);
  act(reload(doc), lee, 'approve', '승인합니다');

  const file = await finalizeDocument(doc.id, lee.id);
  const bytes = await import('node:fs/promises').then((fs) =>
    fs.readFile(new URL(`file:///${process.env.FILE_DIR.replace(/\\/g, '/')}/${file.stored_name}`)),
  );

  const { all, numPages } = await textOf(bytes);
  assert.equal(numPages, 2, '원본 페이지 수가 유지되어야 한다');

  for (const ch of ['생산량', '배합온도', '㎡', '℃', '決', '裁', '1,250', '165']) {
    assert.ok(all.includes(ch), `최종본에 '${ch}' 가 빠졌다`);
  }
  assert.ok(all.includes('결') && all.includes('재'), '결재란 라벨이 있어야 한다');
  assert.ok(all.includes(doc.doc_no), '푸터에 문서번호가 있어야 한다');
  assert.ok(!all.includes('미결재'), '확정본에는 미리보기 워터마크가 없어야 한다');
});

test('미리보기에는 워터마크가 들어간다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);

  const bytes = await buildFlattenedPdf(doc.id, { includeApprovalBox: true, draft: true });
  const { all } = await textOf(bytes);
  assert.ok(all.includes('미결재'), '미리보기는 확정본과 구분되어야 한다');
});

test('결재란에 직급·전결·대결 표시가 찍힌다', async () => {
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

  const bytes = await buildFlattenedPdf(doc.id, { includeApprovalBox: true, draft: false });
  const { pages } = await textOf(bytes);
  assert.ok(pages[0].includes('팀장'), '1단계 직급이 보여야 한다');
  assert.ok(pages[0].includes('전결'), '전결 처리는 결재란에 전결로 표시되어야 한다');
  assert.ok(pages[0].includes('이팀장') && pages[0].includes('박부장'), '결재자 이름이 있어야 한다');
});

test('상자를 넘치는 긴 한글은 잘려도 최종본 생성은 실패하지 않는다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  addAnnotation(doc, kim, {
    w: 120, h: 40,
    data: { text: '아주 긴 한글 문장을 좁은 상자에 넣어 줄바꿈과 잘림이 제대로 동작하는지 확인한다. '.repeat(6), size: 11 },
  });
  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);

  const bytes = await buildFlattenedPdf(doc.id, {});
  assert.ok(bytes.length > 1000);
  const { all } = await textOf(bytes);
  assert.ok(all.includes('아주 긴'), '적어도 첫 줄은 그려져야 한다');
});

test('폰트에 없는 글자(✕)는 비슷한 글자로 바뀌어 빈칸이 되지 않는다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  addAnnotation(doc, kim, { data: { text: '점검결과 ✕ 불합격 / ✓ 합격', size: 12 } });
  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);

  const { all } = await textOf(await buildFlattenedPdf(doc.id, {}));
  assert.ok(all.includes('×'), '✕ 는 × 로 대체되어야 한다');
  assert.ok(all.includes('√'), '✓ 는 √ 로 대체되어야 한다');
  assert.ok(all.includes('불합격') && all.includes('합격'));
});

test('최종본 해시로 위변조를 잡아낸다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);
  act(reload(doc), lee, 'approve');

  const file = await finalizeDocument(doc.id, lee.id);
  const row = db.prepare(`SELECT sha256 FROM doc_files WHERE id = ?`).get(file.id);

  const fs = await import('node:fs/promises');
  const path = `${process.env.FILE_DIR}/${file.stored_name}`;
  const bytes = await fs.readFile(path);

  assert.equal(sha256(bytes), row.sha256, '저장된 해시가 실제 파일과 일치해야 한다');

  const tampered = Buffer.from(bytes);
  tampered[tampered.length - 40] ^= 0x01; // 1바이트만 바꾼다
  assert.notEqual(sha256(tampered), row.sha256, '1바이트만 달라도 해시가 달라져야 한다');
});

test('주석이 하나도 없어도 최종본이 만들어진다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, [{ approverId: lee.id, stepNo: 1, kind: 'approve' }]);
  submit(doc, kim);
  act(reload(doc), lee, 'approve');

  const file = await finalizeDocument(doc.id, lee.id);
  assert.ok(file.size > 0);
  assert.equal(file.page_count, 2);
});
