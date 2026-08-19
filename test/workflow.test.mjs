/**
 * 결재 상태머신 테스트.
 *
 * 눈으로 클릭해서는 잡히지 않는 것들만 노린다:
 *   순차 진행 / 병렬 합의 / 전결 시 이후 단계 생략 / 반려 후 재상신 회차 분리 /
 *   대결 유효기간 / 권한 없는 사람의 결재 차단 / 회수 조건
 */
import './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, makeDoc, makeUser, reload, stepsOf } from './helpers.mjs';
import { act, setLine, submit, withdraw } from '../server/workflow.js';
import { currentStepFor } from '../server/access.js';

const line = (...items) =>
  items.map((it, i) => ({
    approverId: it.user.id,
    stepNo: it.step ?? i + 1,
    kind: it.kind ?? 'approve',
    canArbitrate: it.arb ?? false,
  }));

test('순차 결재 — 1단계 승인해야 2단계 차례가 온다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const park = makeUser('박부장', '부장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }, { user: park }));
  submit(doc, kim);

  let d = reload(doc);
  assert.equal(d.status, 'pending');
  assert.equal(d.current_step, 1);

  // 2단계 결재자는 아직 자기 차례가 아니다
  assert.equal(currentStepFor(d, park), null);
  assert.throws(() => act(d, park, 'approve'), /결재할 차례가 아닙니다/);

  act(d, lee, 'approve', '확인했습니다');
  d = reload(doc);
  assert.equal(d.current_step, 2, '1단계 승인 후 2단계로 넘어가야 한다');
  assert.equal(d.status, 'pending');

  const out = act(d, park, 'approve');
  d = reload(doc);
  assert.equal(d.status, 'approved');
  assert.equal(d.current_step, null);
  assert.equal(out.finalize, true, '마지막 승인이면 최종본을 만들라고 알려야 한다');

  const steps = stepsOf(doc.id, 1);
  assert.deepEqual(steps.map((s) => s.status), ['approved', 'approved']);
  assert.ok(steps.every((s) => s.sign_snapshot), '결재 시점 도장이 복사되어야 한다');
});

test('병렬 합의 — 같은 단계는 전원이 승인해야 넘어간다', async () => {
  const kim = makeUser('김기안');
  const a = makeUser('합의자A', '과장');
  const b = makeUser('합의자B', '과장');
  const boss = makeUser('박부장', '부장');
  const doc = await makeDoc(kim);

  setLine(
    doc, kim,
    line({ user: a, step: 1, kind: 'agree' }, { user: b, step: 1, kind: 'agree' }, { user: boss, step: 2 }),
  );
  submit(doc, kim);

  act(reload(doc), a, 'approve');
  let d = reload(doc);
  assert.equal(d.current_step, 1, 'A만 승인했으면 아직 1단계에 머물러야 한다');
  assert.equal(currentStepFor(d, boss), null);

  act(d, b, 'approve');
  d = reload(doc);
  assert.equal(d.current_step, 2, '전원 승인 후에야 2단계로');

  act(d, boss, 'approve');
  assert.equal(reload(doc).status, 'approved');
});

test('전결 — 이후 단계는 모두 생략되고 문서가 완료된다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const park = makeUser('박부장', '부장');
  const ceo = makeUser('최대표', '대표이사');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }, { user: park, arb: true }, { user: ceo }));
  submit(doc, kim);
  act(reload(doc), lee, 'approve');

  const out = act(reload(doc), park, 'arbitrate', '전결 처리합니다');
  const d = reload(doc);
  assert.equal(d.status, 'approved');
  assert.equal(out.finalize, true);

  const byName = Object.fromEntries(
    stepsOf(doc.id, 1).map((s) => [db.prepare(`SELECT name FROM users WHERE id=?`).get(s.approver_id).name, s.status]),
  );
  assert.equal(byName['이팀장'], 'approved');
  assert.equal(byName['박부장'], 'arbitrated');
  assert.equal(byName['최대표'], 'skipped', '전결 뒤 단계는 생략되어야 한다');
});

test('전결 권한이 없으면 전결할 수 없다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee })); // arb: false
  submit(doc, kim);
  assert.throws(() => act(reload(doc), lee, 'arbitrate'), /전결 권한이 없습니다/);
});

test('반려 — 사유가 없으면 막고, 나머지 결재자는 생략된다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const park = makeUser('박부장', '부장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }, { user: park }));
  submit(doc, kim);

  assert.throws(() => act(reload(doc), lee, 'reject', '   '), /반려 사유/);

  act(reload(doc), lee, 'reject', '금액 근거가 부족합니다');
  const d = reload(doc);
  assert.equal(d.status, 'rejected');
  assert.equal(d.current_step, null);

  const steps = stepsOf(doc.id, 1);
  assert.equal(steps[0].status, 'rejected');
  assert.equal(steps[0].comment, '금액 근거가 부족합니다');
  assert.equal(steps[1].status, 'skipped');
});

test('반려 후 재상신 — 회차가 분리되고 1회차 기록은 남는다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }));
  submit(doc, kim);
  act(reload(doc), lee, 'reject', '보완 필요');

  // 반려 상태에서 재상신하면 결재선을 그대로 다시 태운다
  submit(reload(doc), kim);
  const d = reload(doc);
  assert.equal(d.status, 'pending');
  assert.equal(d.round, 2, '재상신하면 회차가 올라가야 한다');

  assert.equal(stepsOf(doc.id, 1)[0].status, 'rejected', '1회차 반려 기록은 그대로 남아야 한다');
  assert.equal(stepsOf(doc.id, 2)[0].status, 'current');

  act(reload(doc), lee, 'approve');
  assert.equal(reload(doc).status, 'approved');
});

test('반려 후 결재선을 바꾸면 새 회차에만 반영된다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const park = makeUser('박부장', '부장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }));
  submit(doc, kim);
  act(reload(doc), lee, 'reject', '반려');

  setLine(reload(doc), kim, line({ user: park })); // 결재자 교체
  assert.equal(stepsOf(doc.id, 1).length, 1, '1회차는 건드리지 않는다');
  assert.equal(stepsOf(doc.id, 2)[0].approver_id, park.id);

  submit(reload(doc), kim);
  assert.equal(reload(doc).round, 2);
  assert.throws(() => act(reload(doc), lee, 'approve'), /결재할 차례가 아닙니다/);
  act(reload(doc), park, 'approve');
  assert.equal(reload(doc).status, 'approved');
});

test('대결 — 유효기간 안에서만 대신 결재할 수 있고, 실제 처리자가 기록된다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const sub = makeUser('대결자', '팀장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }));
  submit(doc, kim);

  // 위임 전에는 불가
  assert.throws(() => act(reload(doc), sub, 'approve'), /결재할 차례가 아닙니다/);

  // 이미 지난 기간의 위임도 불가
  db.prepare(`INSERT INTO delegations (user_id, delegate_id, start_date, end_date) VALUES (?,?,?,?)`)
    .run(lee.id, sub.id, '2000-01-01', '2000-01-31');
  assert.throws(() => act(reload(doc), sub, 'approve'), /결재할 차례가 아닙니다/);

  // 오늘을 포함하는 위임이면 가능
  db.prepare(
    `INSERT INTO delegations (user_id, delegate_id, start_date, end_date)
     VALUES (?,?, date('now','localtime','-1 day'), date('now','localtime','+1 day'))`,
  ).run(lee.id, sub.id);

  act(reload(doc), sub, 'approve', '대결합니다');
  const step = stepsOf(doc.id, 1)[0];
  assert.equal(step.status, 'approved');
  assert.equal(step.approver_id, lee.id, '결재선의 주인은 그대로');
  assert.equal(step.acted_by, sub.id, '실제 처리자는 대결자로 남아야 한다');
});

test('회수 — 아무도 결재하기 전에만 가능하다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const park = makeUser('박부장', '부장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }, { user: park }));
  submit(doc, kim);

  withdraw(reload(doc), kim);
  let d = reload(doc);
  assert.equal(d.status, 'draft');
  assert.equal(d.current_step, null);

  submit(d, kim);
  act(reload(doc), lee, 'approve');
  assert.throws(() => withdraw(reload(doc), kim), /이미 결재가 진행되어/);
});

test('기안자가 아니면 상신·회수할 수 없다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee }));
  assert.throws(() => submit(doc, lee), /기안자만 상신/);
  assert.throws(() => setLine(doc, lee, line({ user: kim })), /기안자만 결재선을/);

  submit(doc, kim);
  assert.throws(() => withdraw(reload(doc), lee), /기안자만 회수/);
});

test('결재선 검증 — 빈 결재선, 중복 결재자는 거부한다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const doc = await makeDoc(kim);

  assert.throws(() => setLine(doc, kim, []), /최소 한 명은/);
  assert.throws(
    () => setLine(doc, kim, line({ user: lee, step: 1 }, { user: lee, step: 2 })),
    /두 번 있습니다/,
  );
  // 참조는 결재자와 겹쳐도 된다
  setLine(doc, kim, line({ user: lee, step: 1 }, { user: lee, step: 0, kind: 'refer' }));
  assert.equal(stepsOf(doc.id, 1).length, 2);
});

test('참조자는 진행을 막지 않는다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const watcher = makeUser('참조자', '대리');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: lee, step: 1 }, { user: watcher, step: 0, kind: 'refer' }));
  submit(doc, kim);

  assert.equal(currentStepFor(reload(doc), watcher), null, '참조자에게는 결재 차례가 오지 않는다');
  act(reload(doc), lee, 'approve');
  assert.equal(reload(doc).status, 'approved', '참조자가 열람하지 않아도 결재는 완료된다');
});

test('PDF가 없으면 상신할 수 없다', async () => {
  const kim = makeUser('김기안');
  const lee = makeUser('이팀장', '팀장');
  const info = db
    .prepare(`INSERT INTO documents (doc_no, title, drafter_id, status) VALUES ('X-1','첨부없음',?,'draft')`)
    .run(kim.id);
  const doc = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(info.lastInsertRowid);

  setLine(doc, kim, line({ user: lee }));
  assert.throws(() => submit(doc, kim), /PDF 문서를 먼저 첨부/);
});

test('결재 단계 번호가 띄엄띄엄이어도 1,2,3으로 정리된다', async () => {
  const kim = makeUser('김기안');
  const a = makeUser('A', '팀장');
  const b = makeUser('B', '부장');
  const doc = await makeDoc(kim);

  setLine(doc, kim, line({ user: a, step: 5 }, { user: b, step: 90 }));
  assert.deepEqual(stepsOf(doc.id, 1).map((s) => s.step_no), [1, 2]);

  submit(doc, kim);
  assert.equal(reload(doc).current_step, 1);
});
