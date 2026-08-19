/**
 * 초기 데이터 생성.  npm run seed
 *
 * 여러 번 실행해도 안전하다(이미 있으면 건너뛴다).
 * 샘플 양식 PDF는 한글이 제대로 임베드되는지 곧바로 확인할 수 있도록 직접 만들어 넣는다.
 */
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { db } from './db.js';
import { config } from './config.js';
import { hashPassword } from './auth.js';
import { savePdf } from './storage.js';
import { drawLine, safeWidth } from './pdfdraw.js';

const DEPARTMENTS = [
  { key: 'ceo', name: '대표이사실', parent: null },
  { key: 'mgmt', name: '관리부', parent: null },
  { key: 'prod', name: '생산부', parent: null },
  { key: 'qc', name: '품질관리부', parent: 'prod' },
];

const USERS = [
  { emp_no: 'kim',  name: '김기안', dept: 'prod', rank: '사원',     role: 'user',  pw: 'test1234' },
  { emp_no: 'lee',  name: '이팀장', dept: 'prod', rank: '팀장',     role: 'user',  pw: 'test1234' },
  { emp_no: 'park', name: '박부장', dept: 'mgmt', rank: '부장',     role: 'user',  pw: 'test1234' },
  { emp_no: 'choi', name: '최대표', dept: 'ceo',  rank: '대표이사', role: 'user',  pw: 'test1234' },
];

const TEMPLATES = [
  { name: '지출결의서', category: '회계', desc: '비용 지출 전 결재를 받는 표준 양식' },
  { name: '휴가원', category: '인사', desc: '연차·경조사 휴가 신청서' },
  { name: '업무기안서', category: '일반', desc: '일반 업무 품의' },
];

async function main() {
  const deptIds = new Map();
  for (const d of DEPARTMENTS) {
    const found = db.prepare(`SELECT id FROM departments WHERE name = ?`).get(d.name);
    if (found) {
      deptIds.set(d.key, found.id);
      continue;
    }
    const info = db
      .prepare(`INSERT INTO departments (name, parent_id, sort_order) VALUES (?,?,?)`)
      .run(d.name, d.parent ? deptIds.get(d.parent) : null, DEPARTMENTS.indexOf(d));
    deptIds.set(d.key, Number(info.lastInsertRowid));
    console.log(`  부서 생성: ${d.name}`);
  }

  // 관리자
  if (!db.prepare(`SELECT 1 FROM users WHERE emp_no = ?`).get(config.admin.empNo)) {
    const { hash, salt } = hashPassword(config.admin.password);
    db.prepare(
      `INSERT INTO users (emp_no, name, dept_id, rank_title, role, password_hash, salt, must_change_pw)
       VALUES (?,?,?,?,'admin',?,?,1)`,
    ).run(config.admin.empNo, '시스템관리자', deptIds.get('mgmt'), '관리자', hash, salt);
    console.log(`  관리자 생성: ${config.admin.empNo} / ${config.admin.password}  ← 첫 로그인 후 반드시 변경`);
  }

  // 샘플 직원
  for (const [i, u] of USERS.entries()) {
    if (db.prepare(`SELECT 1 FROM users WHERE emp_no = ?`).get(u.emp_no)) continue;
    const { hash, salt } = hashPassword(u.pw);
    db.prepare(
      `INSERT INTO users (emp_no, name, dept_id, rank_title, role, password_hash, salt, sort_order)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(u.emp_no, u.name, deptIds.get(u.dept), u.rank, u.role, hash, salt, i);
    console.log(`  직원 생성: ${u.emp_no} (${u.name} ${u.rank}) / ${u.pw}`);
  }

  // 샘플 양식
  const adminId = db.prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`).get()?.id;
  for (const [i, t] of TEMPLATES.entries()) {
    if (db.prepare(`SELECT 1 FROM templates WHERE name = ?`).get(t.name)) continue;

    const info = db
      .prepare(
        `INSERT INTO templates (name, category, description, default_line_json, sort_order)
         VALUES (?,?,?,'[]',?)`,
      )
      .run(t.name, t.category, t.desc, i);

    const pdf = await makeTemplatePdf(t.name);
    const file = await savePdf({
      docId: null,
      kind: 'original',
      buf: Buffer.from(pdf),
      origName: `${t.name}.pdf`,
      userId: adminId,
    });
    db.prepare(`UPDATE templates SET file_id = ? WHERE id = ?`).run(file.id, info.lastInsertRowid);
    console.log(`  양식 생성: ${t.name}`);
  }

  console.log('\n초기 데이터 준비 완료.');
  console.log(`  ${config.admin.empNo} / ${config.admin.password}  (관리자)`);
  console.log('  kim, lee, park, choi / test1234  (샘플 직원)');
}

/** A4 한 장짜리 한글 양식 PDF를 만든다 (테스트/데모용) */
async function makeTemplatePdf(title) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await readFile(config.fontPath), { subset: true });
  const page = doc.addPage([595.28, 841.89]); // A4
  const { width, height } = page.getSize();

  const center = (text, size, y, bold = false) =>
    drawLine(page, text, (width - safeWidth(font, text, size)) / 2, y, {
      font, size, color: rgb(0.1, 0.1, 0.1), bold,
    });
  const at = (text, x, y, size = 10.5, color = rgb(0.15, 0.15, 0.15)) =>
    drawLine(page, text, x, y, { font, size, color });

  center(title, 22, height - 90, true);
  page.drawLine({
    start: { x: 60, y: height - 100 }, end: { x: width - 60, y: height - 100 },
    thickness: 1.2, color: rgb(0.2, 0.2, 0.2),
  });

  const rows = [
    ['소속 부서', ''],
    ['기안자', ''],
    ['기안일', ''],
    ['제목', ''],
    ['금액', '￦'],
    ['적요', ''],
  ];
  let y = height - 150;
  for (const [label, value] of rows) {
    const rowH = label === '적요' ? 150 : 30;
    page.drawRectangle({
      x: 60, y: y - rowH, width: 110, height: rowH,
      borderColor: rgb(0.35, 0.35, 0.35), borderWidth: 0.7, color: rgb(0.96, 0.96, 0.97),
    });
    page.drawRectangle({
      x: 170, y: y - rowH, width: width - 230, height: rowH,
      borderColor: rgb(0.35, 0.35, 0.35), borderWidth: 0.7,
    });
    at(label, 74, y - rowH / 2 - 4, 10.5);
    if (value) at(value, 182, y - rowH / 2 - 4, 10.5, rgb(0.5, 0.5, 0.5));
    y -= rowH;
  }

  at('위와 같이 결재를 요청합니다.', 60, y - 40, 11);
  at('※ 이 문서는 dhpdf 전자결재 시스템의 샘플 양식입니다. 관리자 화면에서 실제 사내 양식으로 교체하세요.',
     60, 60, 8, rgb(0.55, 0.55, 0.55));

  return doc.save();
}

await main();
