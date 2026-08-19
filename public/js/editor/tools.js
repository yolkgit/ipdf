/** 편집 도구 막대 — 도구 선택과 색·크기 설정. */
import { ANNOT } from '../constants.js';
import { $, $$, html, raw } from '../ui.js';

const TOOLS = [
  { id: '', icon: '↖', label: '선택', key: 'V', title: '선택 · 이동 · 크기 조절' },
  { id: ANNOT.TEXT, icon: 'T', label: '텍스트', key: 'T', title: '눌러서 글상자를 놓고, 두 번 눌러 고칩니다' },
  { id: ANNOT.HIGHLIGHT, icon: '▬', label: '형광펜', key: 'H', title: '끌어서 칠합니다' },
  { id: ANNOT.INK, icon: '✎', label: '펜', key: 'P', title: '자유롭게 긋기 (Apple Pencil 필압 지원)' },
  { id: ANNOT.RECT, icon: '▭', label: '사각형', key: 'R' },
  { id: ANNOT.ELLIPSE, icon: '◯', label: '원' },
  { id: ANNOT.ARROW, icon: '↗', label: '화살표', key: 'A' },
  { id: ANNOT.LINE, icon: '／', label: '선' },
  { id: ANNOT.IMAGE, icon: '🖼', label: '이미지', title: 'PNG · JPG 넣기' },
  { id: ANNOT.SIGN, icon: '✒', label: '서명', title: '저장해 둔 내 서명을 찍습니다' },
  { id: ANNOT.STAMP, icon: '㊞', label: '도장', title: '저장해 둔 내 도장을 찍습니다' },
];

export function toolbarHtml() {
  return html`
    <div class="toolbar" data-toolbar>
      <div class="toolbar__group">
        ${raw(TOOLS.map((t) => html`
          <button class="tool" data-tool="${t.id}" title="${t.title ?? t.label}${t.key ? ` (${t.key})` : ''}">
            <span class="tool__icon" aria-hidden="true">${t.icon}</span>
            <span class="tool__label">${t.label}</span>
          </button>`).join(''))}
      </div>

      <div class="toolbar__group">
        <button class="tool" data-act="textedit" title="원본에 인쇄된 글자를 덮어쓰고 고칩니다 (제한적)">
          <span class="tool__icon" aria-hidden="true">✏️</span><span class="tool__label">글자 고치기</span>
        </button>
        <button class="tool" data-act="formfill" title="PDF에 들어 있는 입력 칸을 채웁니다">
          <span class="tool__icon" aria-hidden="true">🧾</span><span class="tool__label">양식 입력</span>
        </button>
      </div>

      <div class="toolbar__group">
        <label title="선 · 도형 · 펜 색">
          <input type="color" data-style="color" value="#d32f2f"><span class="tool__label">선</span>
        </label>
        <label title="형광펜 색">
          <input type="color" data-style="highlight" value="#ffe957"><span class="tool__label">형광</span>
        </label>
        <label title="글자 색">
          <input type="color" data-style="textColor" value="#111111"><span class="tool__label">글자</span>
        </label>
      </div>

      <div class="toolbar__group">
        <label title="글자 크기 (pt)">
          <span class="tool__label">크기</span>
          <select data-style="size">
            ${raw([8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48].map(
              (s) => `<option value="${s}"${s === 12 ? ' selected' : ''}>${s}</option>`).join(''))}
          </select>
        </label>
        <label title="선 굵기">
          <span class="tool__label">굵기</span>
          <select data-style="lineWidth">
            ${raw([0.8, 1.2, 1.6, 2.4, 3.5, 5, 8].map(
              (s) => `<option value="${s}"${s === 1.6 ? ' selected' : ''}>${s}</option>`).join(''))}
          </select>
        </label>
      </div>

      <div class="toolbar__group toolbar__group--last">
        <button class="tool" data-act="clear-page" title="이 페이지의 표시를 모두 지웁니다">🧹 페이지 비우기</button>
      </div>
    </div>`;
}

/**
 * 도구 막대를 편집기에 연결한다.
 * @returns {{ setActive(id): void }}
 */
export function wireToolbar(root, editor, viewer, actions = {}) {
  const bar = $('[data-toolbar]', root);
  if (!bar) return { setActive() {} };

  const setActive = (id) => {
    $$('[data-tool]', bar).forEach((b) => b.classList.toggle('is-active', b.dataset.tool === (id ?? '')));
  };
  setActive(null);

  const choose = (id) => {
    const next = editor.tool === id ? null : id;
    editor.setTool(next);
    setActive(next);
  };

  bar.addEventListener('click', (e) => {
    const toolBtn = e.target.closest('[data-tool]');
    if (toolBtn && !toolBtn.disabled) return choose(toolBtn.dataset.tool || null);

    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act && actions[act]) actions[act]();
  });

  bar.addEventListener('input', (e) => {
    const key = e.target.dataset?.style;
    if (!key) return;
    editor.setStyle({ [key]: e.target.type === 'color' ? e.target.value : Number(e.target.value) });
  });

  // 한 번 쓰고 끝나는 도구(글상자·이미지·서명·도장)는 놓자마자 선택 모드로 돌아간다
  const ONE_SHOT = new Set([ANNOT.TEXT, ANNOT.IMAGE, ANNOT.SIGN, ANNOT.STAMP]);
  const origAdd = editor._add.bind(editor);
  editor._add = (partial) => {
    const a = origAdd(partial);
    if (ONE_SHOT.has(a.type)) {
      // 방금 만든 것은 선택된 채로 두고 도구만 해제한다
      const justAdded = editor.selectedId;
      editor.setTool(null);
      editor.select(justAdded);
      setActive(null);
    }
    return a;
  };

  const SHORTCUTS = {
    v: null, t: ANNOT.TEXT, h: ANNOT.HIGHLIGHT, p: ANNOT.INK,
    r: ANNOT.RECT, a: ANNOT.ARROW,
  };

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches('input, textarea, select') || e.target.isContentEditable) return;

    if (e.key === 'Escape') return choose(editor.tool); // 같은 도구를 고르면 해제된다

    const key = e.key.toLowerCase();
    if (key in SHORTCUTS) {
      editor.setTool(SHORTCUTS[key]);
      setActive(SHORTCUTS[key]);
    }
  });

  return { setActive };
}
