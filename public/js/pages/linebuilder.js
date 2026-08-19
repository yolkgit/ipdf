/** 결재선 지정 — 왼쪽 조직도에서 사람을 골라 오른쪽 결재선에 쌓는다. */
import { api } from '../api.js';
import { $, $$, esc, html, modal, raw, toast, toastError } from '../ui.js';
import { loadOrg, me } from '../store.js';
import { STEP_KIND_LABEL } from '../../shared/constants.mjs';

/**
 * @param docId
 * @param current 기존 결재선 (서버 형식)
 * @returns 저장했으면 true
 */
export async function openLineBuilder({ docId, current = [] }) {
  const { users, departments } = await loadOrg();
  const myId = me()?.id;

  // 서버 형식 → 편집기 형식
  let line = current.map((s) => ({
    approverId: s.approver_id ?? s.approverId,
    name: s.approver_name ?? s.name,
    rank: s.approver_rank ?? s.rank,
    dept: s.approver_dept ?? s.dept,
    kind: s.kind ?? 'approve',
    canArbitrate: !!(s.can_arbitrate ?? s.canArbitrate),
  }));

  let saved = false;

  await modal({
    title: '결재선 지정',
    width: 780,
    body: html`
      <div class="linebuilder">
        <div class="linebuilder__pool">
          <h4>조직도에서 고르기</h4>
          <div style="padding:8px 10px;border-bottom:1px solid var(--line)">
            <input class="input" data-search placeholder="이름·사번·부서로 찾기" autocomplete="off">
          </div>
          <div class="linebuilder__scroll" data-pool></div>
        </div>
        <div class="linebuilder__list">
          <h4>결재선 <span style="font-weight:400;color:var(--text-3)">위에서 아래 순서로 진행</span></h4>
          <div class="linebuilder__scroll" data-line></div>
          <div style="padding:8px 10px;border-top:1px solid var(--line)">
            <button class="btn btn--sm btn--block" data-act="suggest">최근에 쓴 결재선 불러오기</button>
          </div>
        </div>
      </div>
      <p class="hint" style="margin-top:10px;line-height:1.7">
        · <b>결재</b> 한 명씩 차례로 승인합니다.<br>
        · <b>합의</b> 같은 순번끼리 묶여 전원이 승인해야 다음으로 넘어갑니다. 바로 위 항목과 같은 순번이 됩니다.<br>
        · <b>참조</b> 열람만 하고 진행에는 영향을 주지 않습니다.<br>
        · <b>전결</b> 을 켜면 그 사람이 거기서 문서를 종결할 수 있습니다.
      </p>`,
    footer: `<button class="btn" data-close="cancel">취소</button>
             <button class="btn btn--primary" data-ok>결재선 저장</button>`,

    onMount(body, close, dlg) {
      const poolEl = $('[data-pool]', body);
      const lineEl = $('[data-line]', body);
      const searchEl = $('[data-search]', body);

      const drawPool = (q = '') => {
        const needle = q.trim().toLowerCase();
        const match = (u) =>
          !needle ||
          [u.name, u.emp_no, u.rank_title, u.dept_name].some((v) => String(v ?? '').toLowerCase().includes(needle));

        const byDept = new Map();
        for (const u of users) {
          if (!match(u)) continue;
          const key = u.dept_name ?? '부서 미지정';
          if (!byDept.has(key)) byDept.set(key, []);
          byDept.get(key).push(u);
        }

        if (!byDept.size) {
          poolEl.innerHTML = '<p class="hint" style="padding:14px">찾는 사람이 없습니다.</p>';
          return;
        }

        poolEl.innerHTML = [...byDept.entries()].map(([dept, list]) => html`
          <div class="orgnode">${dept}</div>
          ${raw(list.map((u) => html`
            <div class="orguser" data-add="${u.id}">
              <span>${u.name}</span>
              <span class="orguser__rank">${u.rank_title ?? ''}</span>
              ${u.id === myId ? raw('<span class="tag tag--draft">나</span>') : ''}
              <span style="margin-left:auto;color:var(--text-3);font-size:11.5px">＋</span>
            </div>`).join(''))}`).join('');
      };

      const drawLine = () => {
        if (!line.length) {
          lineEl.innerHTML = '<p class="hint" style="padding:18px;text-align:center">왼쪽에서 결재자를 선택하세요.</p>';
          return;
        }

        // 화면에 보여줄 순번을 계산한다 (합의는 바로 앞과 같은 번호)
        let step = 0;
        const numbers = line.map((it, i) => {
          if (it.kind === 'refer') return '참';
          if (it.kind === 'agree' && i > 0 && line[i - 1].kind !== 'refer') return step || ++step;
          return ++step;
        });

        lineEl.innerHTML = line.map((it, i) => html`
          <div class="lineitem" data-i="${i}">
            <div class="step__no" style="width:22px;height:22px;font-size:11px">${numbers[i]}</div>
            <div>
              <div style="font-weight:600;font-size:13px">${it.name} ${it.rank ?? ''}</div>
              <div style="font-size:11.5px;color:var(--text-3)">${it.dept ?? ''}</div>
            </div>
            <div style="display:grid;gap:3px">
              <select data-kind>
                ${raw(['approve', 'agree', 'refer'].map((k) =>
                  `<option value="${k}"${k === it.kind ? ' selected' : ''}>${esc(STEP_KIND_LABEL[k])}</option>`).join(''))}
              </select>
              <label style="font-size:11px;display:flex;align-items:center;gap:3px;color:var(--text-2)">
                <input type="checkbox" data-arb ${raw(it.canArbitrate ? 'checked' : '')}
                       ${raw(it.kind === 'refer' ? 'disabled' : '')} style="width:auto;min-height:auto"> 전결
              </label>
            </div>
            <div class="lineitem__move">
              <button type="button" data-move="up" title="위로" ${raw(i === 0 ? 'disabled' : '')}>▲</button>
              <button type="button" data-move="down" title="아래로" ${raw(i === line.length - 1 ? 'disabled' : '')}>▼</button>
              <button type="button" data-move="del" title="빼기" style="color:var(--danger)">✕</button>
            </div>
          </div>`).join('');
      };

      poolEl.addEventListener('click', (e) => {
        const id = Number(e.target.closest('[data-add]')?.dataset.add);
        if (!id) return;
        const u = users.find((x) => x.id === id);
        if (line.some((it) => it.approverId === id && it.kind !== 'refer')) {
          return toast(`${u.name} 님은 이미 결재선에 있습니다.`, 'err');
        }
        line.push({ approverId: id, name: u.name, rank: u.rank_title, dept: u.dept_name, kind: 'approve', canArbitrate: false });
        drawLine();
      });

      lineEl.addEventListener('click', (e) => {
        const row = e.target.closest('[data-i]');
        const move = e.target.closest('[data-move]')?.dataset.move;
        if (!row || !move) return;
        const i = Number(row.dataset.i);

        if (move === 'del') line.splice(i, 1);
        else if (move === 'up' && i > 0) line.splice(i - 1, 0, line.splice(i, 1)[0]);
        else if (move === 'down' && i < line.length - 1) line.splice(i + 1, 0, line.splice(i, 1)[0]);
        drawLine();
      });

      lineEl.addEventListener('change', (e) => {
        const row = e.target.closest('[data-i]');
        if (!row) return;
        const i = Number(row.dataset.i);
        if (e.target.dataset.kind !== undefined) {
          line[i].kind = e.target.value;
          if (line[i].kind === 'refer') line[i].canArbitrate = false;
          drawLine();
        }
        if (e.target.dataset.arb !== undefined) line[i].canArbitrate = e.target.checked;
      });

      searchEl.addEventListener('input', () => drawPool(searchEl.value));

      $('[data-act="suggest"]', body).addEventListener('click', async (e) => {
        e.preventDefault();
        try {
          const { line: suggested } = await api.get(`/api/documents/${docId}/suggest-line`);
          if (!suggested.length) return toast('불러올 이전 결재선이 없습니다.', 'err');
          line = suggested.map((s) => ({
            approverId: s.approverId, name: s.approver_name, rank: s.approver_rank,
            dept: s.approver_dept, kind: s.kind, canArbitrate: !!s.canArbitrate,
          }));
          drawLine();
          toast('최근 결재선을 불러왔습니다.');
        } catch (err) { toastError(err); }
      });

      $('[data-ok]', dlg).addEventListener('click', async (e) => {
        e.preventDefault();
        if (!line.some((it) => it.kind !== 'refer')) {
          return toast('결재자를 최소 한 명 지정하세요.', 'err');
        }
        try {
          await api.post(`/api/documents/${docId}/line`, { line: toServer(line) });
          saved = true;
          toast('결재선을 저장했습니다.', 'ok');
          close('ok');
        } catch (err) { toastError(err); }
      });

      drawPool();
      drawLine();
      searchEl.focus();
    },
  });

  return saved;
}

/** 화면 순서를 서버가 이해하는 stepNo 로 바꾼다. 합의는 앞 항목과 같은 번호를 쓴다. */
function toServer(line) {
  let step = 0;
  return line.map((it, i) => {
    let stepNo;
    if (it.kind === 'refer') {
      stepNo = 0;
    } else if (it.kind === 'agree' && i > 0 && line[i - 1].kind !== 'refer' && step > 0) {
      stepNo = step; // 바로 앞과 묶어 병렬 처리
    } else {
      stepNo = ++step;
    }
    return { approverId: it.approverId, stepNo, seq: i, kind: it.kind, canArbitrate: !!it.canArbitrate };
  });
}
