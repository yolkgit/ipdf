/** 관리자 — 직원, 부서, 양식 관리. */
import { api } from '../api.js';
import { $, $$, confirmDialog, esc, fmtDate, html, modal, raw, spinner, toast, toastError } from '../ui.js';
import { isAdmin, loadOrg } from '../store.js';

const TABS = [
  { id: 'users', label: '직원' },
  { id: 'depts', label: '부서' },
  { id: 'templates', label: '양식' },
];

export async function renderAdmin(root, { signal }) {
  if (!isAdmin()) {
    root.innerHTML = '<div class="page"><div class="empty"><div class="empty__icon">🔒</div><p>관리자만 볼 수 있습니다.</p></div></div>';
    return;
  }

  root.innerHTML = html`
    <div class="page">
      <div class="page__head">
        <h1>관리자</h1>
        <div class="spacer"></div>
        <div class="panetabs" style="display:flex;border:1px solid var(--line);border-radius:8px;overflow:hidden">
          ${raw(TABS.map((t, i) => `<button data-tab="${t.id}" class="${i === 0 ? 'is-active' : ''}"
            style="padding:7px 16px;border:0;background:none;cursor:pointer;font-weight:600">${esc(t.label)}</button>`).join(''))}
        </div>
      </div>
      <div data-panel>${raw(spinner())}</div>
    </div>`;

  const panel = $('[data-panel]', root);
  let tab = 'users';

  const draw = async () => {
    panel.innerHTML = spinner();
    $$('[data-tab]', root).forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
    try {
      if (tab === 'users') await drawUsers(panel, signal);
      else if (tab === 'depts') await drawDepts(panel, signal);
      else await drawTemplates(panel, signal);
    } catch (e) { toastError(e); }
  };

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]')?.dataset.tab;
    if (t && t !== tab) { tab = t; draw(); }
  });

  await draw();
}

// ─────────────────────────────  직원  ─────────────────────────────

async function drawUsers(panel, signal) {
  const [{ users }, depts] = await Promise.all([
    api.get('/api/users', { query: { all: 1 }, signal }),
    api.get('/api/departments', { signal }),
  ]);

  panel.innerHTML = html`
    <div class="card">
      <div class="card__head">직원 ${users.length}명
        <div class="spacer"></div>
        <input class="input" data-search placeholder="이름·사번 검색" style="max-width:200px;min-height:30px">
        <button class="btn btn--sm btn--primary" data-act="user-new">＋ 직원 추가</button>
      </div>
      <table class="table">
        <thead><tr><th>사번</th><th>이름</th><th>부서</th><th>직급</th><th>권한</th><th>서명/도장</th><th>상태</th><th></th></tr></thead>
        <tbody data-rows></tbody>
      </table>
    </div>`;

  const rows = $('[data-rows]', panel);
  const drawRows = (q = '') => {
    const n = q.trim().toLowerCase();
    const list = users.filter((u) => !n || [u.name, u.emp_no, u.dept_name].some((v) => String(v ?? '').toLowerCase().includes(n)));
    rows.innerHTML = list.map((u) => html`
      <tr>
        <td class="nowrap">${u.emp_no}</td>
        <td><b>${u.name}</b></td>
        <td>${u.dept_name ?? '-'}</td>
        <td>${u.rank_title || '-'}</td>
        <td>${u.role === 'admin' ? raw('<span class="tag tag--me">관리자</span>') : '일반'}</td>
        <td class="nowrap">${u.has_sign ? '✒' : '·'} ${u.has_stamp ? '㊞' : '·'}</td>
        <td>${u.active ? raw('<span class="tag tag--approved">사용</span>') : raw('<span class="tag tag--canceled">중지</span>')}</td>
        <td><button class="btn btn--sm" data-user-edit="${u.id}">수정</button></td>
      </tr>`).join('');
  };
  drawRows();

  $('[data-search]', panel).addEventListener('input', (e) => drawRows(e.target.value));

  panel.addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="user-new"]')) {
      if (await userDialog(null, depts.flat)) reload();
    }
    const id = e.target.closest('[data-user-edit]')?.dataset.userEdit;
    if (id) {
      const user = users.find((u) => u.id === Number(id));
      if (await userDialog(user, depts.flat)) reload();
    }
  });
}

async function userDialog(user, depts) {
  const isNew = !user;
  let saved = false;

  await modal({
    title: isNew ? '직원 추가' : `${user.name} 정보 수정`,
    body: html`
      <div class="row">
        <div class="field"><label>사번 (로그인 ID)</label>
          <input data-empno value="${user?.emp_no ?? ''}" ${raw(isNew ? '' : 'disabled')}></div>
        <div class="field"><label>이름</label><input data-name value="${user?.name ?? ''}"></div>
      </div>
      <div class="row">
        <div class="field"><label>부서</label>
          <select data-dept>
            <option value="">— 미지정 —</option>
            ${raw(depts.map((d) => `<option value="${d.id}"${d.id === user?.dept_id ? ' selected' : ''}>${esc(d.name)}</option>`).join(''))}
          </select></div>
        <div class="field"><label>직급</label>
          <input data-rank value="${user?.rank_title ?? ''}" placeholder="예: 대리 / 과장 / 부장" list="rank-list">
          <datalist id="rank-list">
            ${raw(['사원', '주임', '대리', '과장', '차장', '부장', '이사', '대표이사'].map((r) => `<option value="${r}">`).join(''))}
          </datalist></div>
      </div>
      <div class="row">
        <div class="field"><label>권한</label>
          <select data-role>
            <option value="user"${user?.role !== 'admin' ? ' selected' : ''}>일반</option>
            <option value="admin"${user?.role === 'admin' ? ' selected' : ''}>관리자</option>
          </select></div>
        <div class="field"><label>${isNew ? '초기 비밀번호' : '비밀번호 재설정 (비우면 유지)'}</label>
          <input data-pw type="text" placeholder="8자 이상" autocomplete="off"></div>
      </div>
      ${isNew ? '' : raw(html`<div class="field">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" data-active ${raw(user.active ? 'checked' : '')} style="width:auto;min-height:auto">
          계정 사용 (끄면 로그인할 수 없습니다)
        </label></div>`)}
      <p class="hint">${isNew || true ? '초기 비밀번호로 처음 로그인하면 본인이 반드시 변경해야 합니다.' : ''}</p>
      <p style="color:var(--danger);min-height:18px;margin:0" data-err></p>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>저장</button>',
    onMount(body, close, dlg) {
      $('[data-ok]', dlg).addEventListener('click', async (e) => {
        e.preventDefault();
        const err = $('[data-err]', body);
        const payload = {
          name: $('[data-name]', body).value.trim(),
          deptId: $('[data-dept]', body).value ? Number($('[data-dept]', body).value) : null,
          rankTitle: $('[data-rank]', body).value.trim(),
          role: $('[data-role]', body).value,
        };
        const pw = $('[data-pw]', body).value;

        if (!payload.name) return (err.textContent = '이름을 입력하세요.');

        try {
          if (isNew) {
            const empNo = $('[data-empno]', body).value.trim();
            if (!empNo) return (err.textContent = '사번을 입력하세요.');
            if (pw.length < 8) return (err.textContent = '초기 비밀번호는 8자 이상이어야 합니다.');
            await api.post('/api/users', { ...payload, empNo, password: pw });
          } else {
            await api.patch(`/api/users/${user.id}`, {
              ...payload,
              active: $('[data-active]', body).checked,
              ...(pw ? { password: pw } : {}),
            });
          }
          saved = true;
          toast('저장했습니다.', 'ok');
          close('ok');
        } catch (e2) { err.textContent = e2.message; }
      });
    },
  });
  return saved;
}

// ─────────────────────────────  부서  ─────────────────────────────

async function drawDepts(panel, signal) {
  const depts = await api.get('/api/departments', { signal });

  panel.innerHTML = html`
    <div class="card">
      <div class="card__head">부서 ${depts.flat.length}개
        <div class="spacer"></div>
        <button class="btn btn--sm btn--primary" data-act="dept-new">＋ 부서 추가</button>
      </div>
      <table class="table">
        <thead><tr><th>부서명</th><th>상위 부서</th><th>인원</th><th></th></tr></thead>
        <tbody>${raw(depts.flat.map((d) => html`
          <tr>
            <td><b>${d.name}</b></td>
            <td>${depts.flat.find((p) => p.id === d.parent_id)?.name ?? '-'}</td>
            <td class="num">${d.user_count}</td>
            <td class="nowrap">
              <button class="btn btn--sm" data-dept-edit="${d.id}">수정</button>
              <button class="btn btn--sm btn--ghost" data-dept-del="${d.id}" style="color:var(--danger)">삭제</button>
            </td>
          </tr>`).join(''))}</tbody>
      </table>
    </div>`;

  panel.addEventListener('click', async (e) => {
    try {
      if (e.target.closest('[data-act="dept-new"]')) {
        if (await deptDialog(null, depts.flat)) return reload();
      }
      const editId = e.target.closest('[data-dept-edit]')?.dataset.deptEdit;
      if (editId) {
        const d = depts.flat.find((x) => x.id === Number(editId));
        if (await deptDialog(d, depts.flat)) return reload();
      }
      const delId = e.target.closest('[data-dept-del]')?.dataset.deptDel;
      if (delId) {
        const d = depts.flat.find((x) => x.id === Number(delId));
        if (!(await confirmDialog(`‘${d.name}’ 부서를 삭제할까요?`, { okText: '삭제', danger: true }))) return;
        await api.del(`/api/departments/${delId}`);
        toast('삭제했습니다.', 'ok');
        reload();
      }
    } catch (err) { toastError(err); }
  });
}

async function deptDialog(dept, all) {
  let saved = false;
  await modal({
    title: dept ? '부서 수정' : '부서 추가',
    body: html`
      <div class="field"><label>부서명</label><input data-name value="${dept?.name ?? ''}"></div>
      <div class="field"><label>상위 부서</label>
        <select data-parent>
          <option value="">— 최상위 —</option>
          ${raw(all.filter((d) => d.id !== dept?.id)
            .map((d) => `<option value="${d.id}"${d.id === dept?.parent_id ? ' selected' : ''}>${esc(d.name)}</option>`).join(''))}
        </select></div>
      <div class="field" style="max-width:140px"><label>정렬 순서</label>
        <input type="number" data-sort value="${dept?.sort_order ?? 0}"></div>
      <p style="color:var(--danger);min-height:18px;margin:0" data-err></p>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>저장</button>',
    onMount(body, close, dlg) {
      $('[data-ok]', dlg).addEventListener('click', async (e) => {
        e.preventDefault();
        const payload = {
          name: $('[data-name]', body).value.trim(),
          parentId: $('[data-parent]', body).value ? Number($('[data-parent]', body).value) : null,
          sortOrder: Number($('[data-sort]', body).value) || 0,
        };
        if (!payload.name) return ($('[data-err]', body).textContent = '부서명을 입력하세요.');
        try {
          dept ? await api.patch(`/api/departments/${dept.id}`, payload) : await api.post('/api/departments', payload);
          saved = true;
          toast('저장했습니다.', 'ok');
          close('ok');
        } catch (err) { $('[data-err]', body).textContent = err.message; }
      });
    },
  });
  return saved;
}

// ─────────────────────────────  양식  ─────────────────────────────

async function drawTemplates(panel, signal) {
  const [{ templates }, { users }] = await Promise.all([
    api.get('/api/templates', { query: { all: 1 }, signal }),
    loadOrg(),
  ]);

  panel.innerHTML = html`
    <div class="card">
      <div class="card__head">양식 ${templates.length}개
        <div class="spacer"></div>
        <button class="btn btn--sm btn--primary" data-act="tpl-new">＋ 양식 추가</button>
      </div>
      <table class="table">
        <thead><tr><th>양식명</th><th>분류</th><th>PDF</th><th>기본 결재선</th><th>상태</th><th></th></tr></thead>
        <tbody>${raw(templates.map((t) => html`
          <tr>
            <td><b>${t.name}</b><div style="font-size:11.5px;color:var(--text-3)">${t.description ?? ''}</div></td>
            <td>${t.category}</td>
            <td class="nowrap">${t.file_name ? `${esc(t.file_name)} (${t.page_count}쪽)` : raw('<span style="color:var(--warn)">없음</span>')}</td>
            <td>${t.defaultLine?.length ? `${t.defaultLine.length}명` : '-'}</td>
            <td>${t.active ? raw('<span class="tag tag--approved">사용</span>') : raw('<span class="tag tag--canceled">숨김</span>')}</td>
            <td class="nowrap">
              <button class="btn btn--sm" data-tpl-edit="${t.id}">수정</button>
              <button class="btn btn--sm" data-tpl-file="${t.id}">PDF 올리기</button>
            </td>
          </tr>`).join(''))}</tbody>
      </table>
    </div>
    <p class="page__sub" style="margin-top:12px">
      사내 표준 양식(기안서·지출결의서·휴가원 등)을 PDF로 올려 두면, 기안할 때 고르기만 하면 됩니다.
      기본 결재선까지 지정해 두면 결재선도 자동으로 채워집니다.
    </p>`;

  panel.addEventListener('click', async (e) => {
    try {
      if (e.target.closest('[data-act="tpl-new"]')) {
        if (await tplDialog(null, users)) return reload();
      }
      const editId = e.target.closest('[data-tpl-edit]')?.dataset.tplEdit;
      if (editId) {
        const t = templates.find((x) => x.id === Number(editId));
        if (await tplDialog(t, users)) return reload();
      }
      const fileId = e.target.closest('[data-tpl-file]')?.dataset.tplFile;
      if (fileId) {
        const file = await new Promise((resolve) => {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = 'application/pdf';
          input.onchange = () => resolve(input.files?.[0] ?? null);
          input.oncancel = () => resolve(null);
          input.click();
        });
        if (!file) return;
        await api.upload(`/api/templates/${fileId}/file`, file, file.name);
        toast('양식 PDF를 올렸습니다.', 'ok');
        reload();
      }
    } catch (err) { toastError(err); }
  });
}

async function tplDialog(tpl, users) {
  let saved = false;
  let line = tpl?.defaultLine ?? [];

  await modal({
    title: tpl ? '양식 수정' : '양식 추가',
    width: 620,
    body: html`
      <div class="row">
        <div class="field"><label>양식명</label><input data-name value="${tpl?.name ?? ''}"></div>
        <div class="field" style="max-width:160px"><label>분류</label>
          <input data-cat value="${tpl?.category ?? '일반'}" list="cat-list">
          <datalist id="cat-list">${raw(['일반', '회계', '인사', '구매', '생산', '품질'].map((c) => `<option value="${c}">`).join(''))}</datalist>
        </div>
      </div>
      <div class="field"><label>설명</label><input data-desc value="${tpl?.description ?? ''}" placeholder="언제 쓰는 양식인지"></div>

      <div class="field">
        <label>기본 결재선 (선택)</label>
        <div style="border:1px solid var(--line);border-radius:8px;padding:8px" data-line-box>
          <div data-line-list></div>
          <select data-add-user style="margin-top:6px">
            <option value="">＋ 결재자 추가…</option>
            ${raw(users.map((u) => `<option value="${u.id}">${esc(`${u.name} ${u.rank_title ?? ''} (${u.dept_name ?? '-'})`)}</option>`).join(''))}
          </select>
        </div>
        <span class="hint">여기 지정한 순서대로 기안 시 결재선이 자동으로 채워집니다.</span>
      </div>

      ${tpl ? raw(html`<div class="field">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" data-active ${raw(tpl.active ? 'checked' : '')} style="width:auto;min-height:auto">
          기안 화면에 표시
        </label></div>`) : ''}
      <p style="color:var(--danger);min-height:18px;margin:0" data-err></p>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>저장</button>',
    onMount(body, close, dlg) {
      const list = $('[data-line-list]', body);
      const drawLine = () => {
        list.innerHTML = line.length
          ? line.map((it, i) => {
              const u = users.find((x) => x.id === it.approverId);
              return html`<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px">
                <span class="step__no" style="width:20px;height:20px;font-size:10px">${i + 1}</span>
                <span>${u ? `${u.name} ${u.rank_title ?? ''}` : `(삭제된 직원 #${it.approverId})`}</span>
                <button type="button" data-rm="${i}" style="margin-left:auto;border:0;background:none;color:var(--danger);cursor:pointer">✕</button>
              </div>`;
            }).join('')
          : '<p class="hint" style="margin:0">지정하지 않으면 기안자가 직접 결재선을 짭니다.</p>';
      };
      drawLine();

      $('[data-add-user]', body).addEventListener('change', (e) => {
        const id = Number(e.target.value);
        e.target.value = '';
        if (!id || line.some((l) => l.approverId === id)) return;
        line.push({ approverId: id, stepNo: line.length + 1, seq: line.length, kind: 'approve', canArbitrate: false });
        drawLine();
      });

      list.addEventListener('click', (e) => {
        const i = e.target.closest('[data-rm]')?.dataset.rm;
        if (i == null) return;
        line.splice(Number(i), 1);
        line.forEach((l, idx) => { l.stepNo = idx + 1; l.seq = idx; });
        drawLine();
      });

      $('[data-ok]', dlg).addEventListener('click', async (e) => {
        e.preventDefault();
        const payload = {
          name: $('[data-name]', body).value.trim(),
          category: $('[data-cat]', body).value.trim() || '일반',
          description: $('[data-desc]', body).value,
          defaultLine: line,
          ...(tpl ? { active: $('[data-active]', body).checked } : {}),
        };
        if (!payload.name) return ($('[data-err]', body).textContent = '양식명을 입력하세요.');
        try {
          tpl ? await api.patch(`/api/templates/${tpl.id}`, payload) : await api.post('/api/templates', payload);
          saved = true;
          toast('저장했습니다.', 'ok');
          close('ok');
        } catch (err) { $('[data-err]', body).textContent = err.message; }
      });
    },
  });
  return saved;
}

const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
