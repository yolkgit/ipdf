/** 새 기안 — 제목·내용·양식을 정하고 문서를 만든다. 만든 뒤에는 문서 화면으로 넘어간다. */
import { api } from '../api.js';
import { $, $$, esc, html, raw, spinner, toast, toastError } from '../ui.js';

export async function renderDraft(root, { signal }) {
  root.innerHTML = `<div class="page">${spinner()}</div>`;
  const { templates } = await api.get('/api/templates', { signal });

  root.innerHTML = html`
    <div class="page" style="max-width:760px">
      <div class="page__head"><h1>새 기안</h1></div>

      <form class="card" data-form>
        <div class="card__body">
          <div class="field">
            <label for="d-title">제목 <span style="color:var(--danger)">*</span></label>
            <input id="d-title" name="title" required maxlength="120" placeholder="예: 8월 아스팔트 원자재 구매 건">
          </div>

          <div class="field">
            <label for="d-template">양식</label>
            <select id="d-template" name="templateId">
              <option value="">양식 없이 시작 (내 PDF를 직접 올립니다)</option>
              ${raw(groupTemplates(templates))}
            </select>
            <span class="hint" data-tpl-hint>양식을 고르면 그 서식 PDF와 기본 결재선이 함께 들어옵니다.</span>
          </div>

          <div class="field">
            <label for="d-body">기안 사유 / 내용</label>
            <textarea id="d-body" name="body" rows="6"
              placeholder="결재를 요청하는 이유를 적어 주세요. 결재자에게 그대로 보입니다."></textarea>
          </div>

          <div class="field" style="max-width:220px">
            <label for="d-urgency">중요도</label>
            <select id="d-urgency" name="urgency">
              <option value="normal">보통</option>
              <option value="urgent">긴급 — 목록 맨 위에 표시</option>
            </select>
          </div>
        </div>

        <div class="card__head" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end">
          <a class="btn" href="#/drafted">취소</a>
          <button class="btn btn--primary" type="submit">문서 만들기 →</button>
        </div>
      </form>

      <p class="page__sub" style="margin-top:14px">
        문서를 만들면 PDF 첨부 · 표시 넣기 · 결재선 지정 화면으로 넘어갑니다.
        상신하기 전까지는 임시저장 상태로 언제든 고칠 수 있습니다.
      </p>
    </div>`;

  const form = $('[data-form]', root);
  const hint = $('[data-tpl-hint]', root);

  $('#d-template', root).addEventListener('change', (e) => {
    const tpl = templates.find((t) => String(t.id) === e.target.value);
    hint.textContent = tpl
      ? `${tpl.description || tpl.name}${tpl.page_count ? ` · ${tpl.page_count}쪽` : ''}${tpl.defaultLine?.length ? ` · 기본 결재선 ${tpl.defaultLine.length}명 포함` : ''}`
      : '양식을 고르면 그 서식 PDF와 기본 결재선이 함께 들어옵니다.';
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    btn.disabled = true;

    const data = Object.fromEntries(new FormData(form));
    try {
      const { id } = await api.post('/api/documents', {
        title: data.title.trim(),
        body: data.body,
        urgency: data.urgency,
        templateId: data.templateId || null,
      });
      toast('문서를 만들었습니다.', 'ok');
      location.hash = `#/doc/${id}`;
    } catch (err) {
      toastError(err);
      btn.disabled = false;
    }
  });

  $('#d-title', root).focus();
}

function groupTemplates(templates) {
  if (!templates.length) return '';
  const byCat = new Map();
  for (const t of templates) {
    if (!byCat.has(t.category)) byCat.set(t.category, []);
    byCat.get(t.category).push(t);
  }
  return [...byCat.entries()]
    .map(([cat, list]) => `<optgroup label="${esc(cat)}">${
      list.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')
    }</optgroup>`)
    .join('');
}
