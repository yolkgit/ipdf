// 최종본 PDF를 다시 만든다 (렌더링 코드를 고친 뒤 확인용).
//   node scripts/refinalize.mjs [문서번호]
import { db } from '../server/db.js';
import { finalizeDocument } from '../server/finalize.js';

const docNo = process.argv[2];
const doc = docNo
  ? db.prepare(`SELECT * FROM documents WHERE doc_no = ?`).get(docNo)
  : db.prepare(`SELECT * FROM documents WHERE status = 'approved' ORDER BY id DESC LIMIT 1`).get();

if (!doc) {
  console.error('결재 완료된 문서가 없습니다.');
  process.exit(1);
}

const file = await finalizeDocument(doc.id, doc.drafter_id);
console.log(`${doc.doc_no} 최종본 v${file.version} 재생성 완료`);
