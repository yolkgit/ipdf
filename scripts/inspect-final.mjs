// 방금 만들어진 최종본 PDF를 열어 내용이 제대로 들어갔는지 확인한다.
//   node scripts/inspect-final.mjs [문서번호]
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { db } from '../server/db.js';
import { config } from '../server/config.js';
import { sha256 } from '../server/storage.js';

const docNo = process.argv[2];
const doc = docNo
  ? db.prepare(`SELECT * FROM documents WHERE doc_no = ?`).get(docNo)
  : db.prepare(`SELECT * FROM documents WHERE status = 'approved' ORDER BY id DESC LIMIT 1`).get();

if (!doc) {
  console.error('결재 완료된 문서가 없습니다.');
  process.exit(1);
}

const file = db
  .prepare(`SELECT * FROM doc_files WHERE doc_id = ? AND kind = 'final' ORDER BY version DESC LIMIT 1`)
  .get(doc.id);
if (!file) {
  console.error(`${doc.doc_no} 에 최종본이 없습니다.`);
  process.exit(1);
}

const bytes = await readFile(path.join(config.fileDir, file.stored_name));

console.log(`\n■ ${doc.doc_no}  ${doc.title}`);
console.log(`  상태 ${doc.status} · ${doc.round}회차 · ${(bytes.length / 1024).toFixed(0)}KB`);
console.log(`  해시 일치: ${sha256(bytes) === file.sha256 ? '✅' : '❌ 불일치!'}`);

const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
console.log(`  페이지 ${pdf.numPages}쪽`);

for (let i = 1; i <= pdf.numPages; i++) {
  const text = (await (await pdf.getPage(i)).getTextContent()).items.map((it) => it.str).join('');
  console.log(`\n  ── ${i}쪽 추출 텍스트 ──`);
  console.log('  ' + text.replace(/\s+/g, ' ').trim().slice(0, 600));
}

// 결재선이 실제로 찍혔는지 대조
const steps = db
  .prepare(
    `SELECT s.status, s.acted_at, u.name, u.rank_title
       FROM approval_steps s JOIN users u ON u.id = s.approver_id
      WHERE s.doc_id = ? AND s.round = ? AND s.kind IN ('approve','agree')
      ORDER BY s.step_no`,
  )
  .all(doc.id, doc.round);

const page1 = (await (await pdf.getDocument ? pdf : pdf).getPage(1));
const page1Text = (await page1.getTextContent()).items.map((it) => it.str).join('');

console.log('\n  ── 결재란 대조 ──');
for (const s of steps) {
  const hasName = page1Text.includes(s.name);
  const label = s.status === 'arbitrated' ? '전결' : s.rank_title;
  const hasLabel = page1Text.includes(label);
  console.log(`  ${s.name} ${s.rank_title} (${s.status}) — 이름 ${hasName ? '✅' : '❌'} / ‘${label}’ 표기 ${hasLabel ? '✅' : '❌'}`);
}

const checks = [
  ['문서번호 푸터', page1Text.includes(doc.doc_no)],
  ['주석 한글', page1Text.includes('단가 인상분')],
  ['원화 기호 ￦', page1Text.includes('￦') || page1Text.includes('1,250,000')],
  ['섭씨 ℃', page1Text.includes('℃')],
  ['결재란 라벨', page1Text.includes('결') && page1Text.includes('재')],
  ['미리보기 워터마크 없음', !page1Text.includes('미결재')],
];
console.log('\n  ── 내용 점검 ──');
for (const [label, ok] of checks) console.log(`  ${ok ? '✅' : '❌'} ${label}`);

const failed = checks.filter(([, ok]) => !ok);
process.exit(failed.length ? 1 : 0);
