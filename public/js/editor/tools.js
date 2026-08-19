/** 편집 도구 막대 — 주석 도구 선택과 스타일 설정. */
import { ANNOT } from '../../shared/constants.mjs';
import { $, $$, html, raw, toast } from '../ui.js';

const TOOLS = [
  { id: null, icon: '↖', label: '선택', title: '선택 / 이동 (Esc)' },
  { id: ANNOT.TEXT, icon: 'T', label: '텍스트', title: '텍스트 상자 — 눌러서 넣고 두 번 눌러 고칩니다' },
  { id: ANNOT.HIGHLIGHT, icon: '▬', label: '형광펜', title: '형광펜 — 끌어서 칠합니다' },
  { id: ANNOT.INK, icon: '✎', label: '펜', title: '자유롭게 긋기 (Apple Pencil 필압 지원)' },
  { id: ANNOT.RECT, icon: '▭', label: '사각형' },
  { id: ANNOT.ELLIPSE, icon: '◯', label: '원' },
  { id: ANNOT.ARROW, icon: '↗', label: '화살표' },
  { id: ANNOT.LINE, icon: '／', label: '선' },
  { id: ANNOT.IMAGE, icon: '🖼', label: '이미지', title: '이미지 넣기 (PNG/JPG, 2MB 이하)' },
];

export function toolbarHtml({ hasSign, hasStamp }) {
  return html`
    <div class="toolbar" data-toolbar>
      <div class="toolbar__group">
        ${raw(TOOLS.map((t) => html`
          <button class="tool" data-tool="${t.id ?? ''}" title="${t.title ?? t.label}">
            <span aria-hidden="true">${t.icon}</span><span class="tool__label">${t.label}</span>
          </button>`).join(''))}
      </div>

      <div class="toolbar__group">
        <button class="tool" data-tool="${ANNOT.SIGN}" title="${hasSign ? '내 서명 찍기' : '내 정보에서 서명을 먼저 등록하세요'}"
                ${raw(hasSign ? '' : 'disabled')}>✒ 서명</button>
        <button class="tool" data-tool="${ANNOT.STAMP}" title="${hasStamp ? '내 도장 찍기' : '내 정보에서 도장을 먼저 등록하세요'}"
                ${raw(hasStamp ? '' : 'disabled')}>㊞ 도장</button>
      </div>

      <div class="toolbar__group">
        <label title="선·도형·펜 색">색 <input type="color" data-style="color" value="#d32f2f"></label>
        <label title="형광펜 색">형광 <input type="color" data-style="highlight" value="#ffe957"></label>
        <label title="글자 색">글자 <input type="color" data-style="textColor" value="#111111"></label>
      </div>

      <div class="toolbar__group">
        <label title="글자 크기">크기
          <select data-style="size">
            ${raw([8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36].map(
              (s) => `<option value="${s}"${s === 12 ? ' selected' : ''}>${s}</option>`).join(''))}
          </select>
        </label>
        <label title="선 굵기">굵기
          <select data-style="lineWidth">
            ${raw([0.8, 1.2, 1.6, 2.4, 3.5, 5].map(
              (s) => `<option value="${s}"${s === 1.6 ? ' selected' : ''}>${s}</option>`).join(''))}
          </select>
        </label>
      </div>

      <div class="toolbar__group">
        <button class="tool" data-act="clear-page" title="이 페이지에서 내가 넣은 표시를 모두 지웁니다">🧹 페이지 비우기</button>
      </div>

      <div class="toolbar__group" style="border:0">
        <span data-save-state style="font-size:12px;color:var(--text-3)"></span>
      </div>
    </div>`;
}

/**
 * 도구 막대를 편집기에 연결한다.
 * @returns { setSaveState(state) }
 */
export function wireToolbar(root, editor, viewer) {
  const bar = $('[data-toolbar]', root);
  if (!bar) return { setSaveState() {} };

  const setActive = (id) => {
    $$('[data-tool]', bar).forEach((b) => b.classList.toggle('is-active', (b.dataset.tool || null) === (id || null)));
  };
  setActive(null);

  bar.addEventListener('click', (e) => {
    const toolBtn = e.target.closest('[data-tool]');
    if (toolBtn && !toolBtn.disabled) {
      const id = toolBtn.dataset.tool || null;
      const next = editor.tool === id ? null : id;
      editor.setTool(next);
      setActive(next);
      return;
    }

    if (e.target.closest('[data-act="clear-page"]')) {
      const n = editor.clearPage(viewer.currentPage);
      toast(n ? `${viewer.currentPage}쪽에서 ${n}개를 지웠습니다.` : '지울 표시가 없습니다.');
    }
  });

  bar.addEventListener('input', (e) => {
    const key = e.target.dataset?.style;
    if (!key) return;
    const value = e.target.type === 'color' ? e.target.value : Number(e.target.value);
    editor.setStyle({ [key]: value });
  });

  // 도구를 다 쓰면 자동으로 선택 모드로 (한 번 그리고 끝나는 도구들)
  const ONE_SHOT = new Set([ANNOT.TEXT, ANNOT.IMAGE, ANNOT.SIGN, ANNOT.STAMP]);
  const origAdd = editor._add.bind(editor);
  editor._add = (partial) => {
    const a = origAdd(partial);
    if (ONE_SHOT.has(a.type)) {
      editor.setTool(null);
      setActive(null);
    }
    return a;
  };

  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea') || e.target.isContentEditable) return;
    if (e.key === 'Escape') { editor.setTool(null); setActive(null); }
    // 자주 쓰는 것만 단축키
    const map = { t: ANNOT.TEXT, h: ANNOT.HIGHLIGHT, p: ANNOT.INK, r: ANNOT.RECT, a: ANNOT.ARROW, v: null };
    if (e.key.toLowerCase() in map && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const id = map[e.key.toLowerCase()];
      editor.setTool(id);
      setActive(id);
    }
  });

  const stateEl = $('[data-save-state]', bar);
  return {
    setSaveState(state) {
      const text = { saving: '저장 중…', saved: '저장됨 ✓', dirty: '변경됨 — 곧 저장합니다', error: '저장 실패' }[state] ?? '';
      stateEl.textContent = text;
      stateEl.style.color = state === 'error' ? 'var(--danger)' : state === 'saved' ? 'var(--ok)' : 'var(--text-3)';
    },
    setActive,
  };
}
