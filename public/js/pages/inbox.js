/** 결재함 목록 (받은/예정/올린/참조/완료/전체 공용). */
import { api } from '../api.js';
import { $, emptyState, esc, fmtDate, html, raw, spinner } from '../ui.js';
import { DOC_STATUS_LABEL } from '../../shared/constants.mjs';

export async function renderDocList(root, { box, title, desc, signal }) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const q = params.get('q') || '';

  root.innerHTML = html`
    <div class="page">
      <div class="page__head">
        <h1>${title}</h1>
        <div class="spacer"></div>
        ${raw(box === 'drafted'
          ? '<a class="btn btn--primary" href="#/draft/new">＋ 새 기안</a>'
          : '')}
      </div>
      ${desc ? raw(html`<p class="page__sub">${desc}</p>`) : ''}
      ${q ? raw(html`<p class="page__sub">‘${q}’ 검색 결과</p>`) : ''}
      <div class="card"><div data-list>${raw(spinner())}</div></div>
    </div>`;

  const list = $('[data-list]', root);

  const { documents, total } = await api.get('/api/documents', { query: { box, q, limit: 100 }, signal });

  if (!documents.length) {
    list.innerHTML = q
      ? emptyState('🔍', '검색 결과가 없습니다.', '다른 낱말로 찾아보세요.')
      : EMPTY_BY_BOX[box] ?? emptyState('📄', '문서가 없습니다.');
    return;
  }

  list.innerHTML = html`<div class="doclist">${raw(documents.map((d) => docRow(d, box)).join(''))}</div>
    ${total > documents.length
      ? raw(html`<p style="padding:12px;text-align:center;color:var(--text-3);font-size:12.5px">
          전체 ${total}건 중 ${documents.length}건을 보여주고 있습니다. 검색으로 범위를 좁혀 보세요.</p>`)
      : ''}`;

  list.addEventListener('click', (e) => {
    const row = e.target.closest('[data-id]');
    if (row) location.hash = `#/doc/${row.dataset.id}`;
  });
}

function docRow(d, box) {
  const stage = d.status === 'pending' && d.current_step ? `${d.current_step}단계 진행 중` : '';
  return html`
    <div class="docrow" data-id="${d.id}">
      <div class="docrow__no">${d.doc_no}</div>
      <div>
        <div class="docrow__title">
          ${d.urgency === 'urgent' ? raw('<span class="tag tag--urgent">긴급</span>') : ''}
          ${d.title}
          ${d.actionable && box !== 'inbox' ? raw('<span class="tag tag--me">내 차례</span>') : ''}
          ${d.round > 1 ? raw(html`<span class="tag tag--draft">${d.round}차</span>`) : ''}
        </div>
        <div class="docrow__meta">
          <span>${d.drafter_name}${d.drafter_rank ? ` ${d.drafter_rank}` : ''}</span>
          ${d.dept_name ? raw(html`<span>${d.dept_name}</span>`) : ''}
          ${stage ? raw(html`<span>${stage}</span>`) : ''}
          ${d.file_count === 0 ? raw('<span style="color:var(--warn)">첨부 없음</span>') : ''}
        </div>
      </div>
      <div class="docrow__right">
        <span class="tag tag--${d.status}">${DOC_STATUS_LABEL[d.status] ?? d.status}</span>
        <span class="docrow__date">${fmtDate(d.submitted_at || d.created_at)}</span>
      </div>
    </div>`;
}

const EMPTY_BY_BOX = {
  inbox: emptyState('☕', '결재할 문서가 없습니다.', '새 문서가 올라오면 여기에 표시됩니다.'),
  upcoming: emptyState('⏳', '대기 중인 문서가 없습니다.'),
  drafted: emptyState('✏️', '올린 문서가 없습니다.', '오른쪽 위 ‘새 기안’으로 시작해 보세요.'),
  referred: emptyState('👀', '참조 문서가 없습니다.'),
  done: emptyState('✅', '완료된 문서가 없습니다.'),
};

export { esc };
