/** 조직도 — 부서 트리와 소속 직원. 결재선을 짤 때 누가 어디 있는지 확인하는 용도. */
import { $, emptyState, esc, html, raw, spinner } from '../ui.js';
import { isAdmin, loadOrg } from '../store.js';

export async function renderOrg(root, { signal }) {
  root.innerHTML = `<div class="page">${spinner()}</div>`;
  const { users, departments } = await loadOrg({ force: true });

  root.innerHTML = html`
    <div class="page">
      <div class="page__head">
        <h1>조직도</h1>
        <div class="spacer"></div>
        <input class="input" data-search placeholder="이름·사번으로 찾기" style="max-width:240px">
        ${isAdmin() ? raw('<a class="btn" href="#/admin">부서·직원 관리 →</a>') : ''}
      </div>
      <p class="page__sub">직원 ${users.length}명 · 부서 ${departments.flat.length}개</p>

      <div class="card"><div class="card__body" data-tree></div></div>
    </div>`;

  const tree = $('[data-tree]', root);
  const search = $('[data-search]', root);

  const draw = (q = '') => {
    const needle = q.trim().toLowerCase();
    const match = (u) =>
      !needle || [u.name, u.emp_no, u.rank_title].some((v) => String(v ?? '').toLowerCase().includes(needle));

    const usersOf = (deptId) => users.filter((u) => u.dept_id === deptId && match(u));
    const orphans = users.filter((u) => u.dept_id == null && match(u));

    const node = (dept, root = false) => {
      const members = usersOf(dept.id);
      const childHtml = (dept.children ?? []).map((c) => node(c)).join('');
      // 검색 중이면 사람이 없는 가지는 숨긴다
      if (needle && !members.length && !childHtml) return '';

      return html`
        <div class="orgtree__dept ${root ? 'orgtree__dept--root' : ''}">
          <div class="orgtree__name">🏢 ${dept.name}
            <span class="orgtree__count">${members.length}명</span>
          </div>
          ${raw(members.map(personRow).join(''))}
          ${raw(childHtml)}
        </div>`;
    };

    const body = (departments.tree ?? []).map((d) => node(d, true)).join('')
      + (orphans.length
        ? html`<div class="orgtree__dept orgtree__dept--root">
            <div class="orgtree__name">부서 미지정 <span class="orgtree__count">${orphans.length}명</span></div>
            ${raw(orphans.map(personRow).join(''))}</div>`
        : '');

    tree.innerHTML = body || emptyState('🔍', '해당하는 직원이 없습니다.');
  };

  search.addEventListener('input', () => draw(search.value));
  draw();
}

function personRow(u) {
  return html`
    <div class="orguser" style="padding-left:14px;cursor:default">
      <span style="font-weight:600">${u.name}</span>
      <span class="orguser__rank">${u.rank_title ?? ''}</span>
      <span style="color:var(--text-3);font-size:11.5px">${u.emp_no}</span>
      <span style="margin-left:auto;display:flex;gap:5px">
        ${u.has_stamp ? raw('<span class="tag tag--approved" title="도장 등록됨">㊞</span>') : ''}
        ${u.has_sign ? raw('<span class="tag tag--approved" title="서명 등록됨">✒</span>') : ''}
        ${u.role === 'admin' ? raw('<span class="tag tag--me">관리자</span>') : ''}
      </span>
    </div>`;
}

export { esc };
