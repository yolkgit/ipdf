/**
 * 쪽 미리보기 패널 — 썸네일에서 페이지를 직접 관리한다.
 *
 * 고르기: 클릭 / Ctrl(⌘)+클릭 토글 / Shift+클릭 범위
 * 옮기기: 끌어다 놓기 (여러 장 한꺼번에도 된다)
 * 그 밖: 고른 페이지를 회전·복제·삭제·추출
 *
 * 실제 PDF 를 바꾸는 일은 하지 않는다. 무엇을 하고 싶은지만 알려 주고,
 * 파일을 다루는 것은 main.js 한 곳에 모아 둔다.
 */
import { $, $$, html, raw } from './ui.js';

const DRAG_THRESHOLD = 5; // 이만큼 움직여야 "끄는 것"으로 본다 (탭과 구분)

export class PagePanel {
  /**
   * @param root   패널 전체를 담을 요소
   * @param viewer PdfViewer
   * @param onAction (action, pages, extra) => Promise<void>
   */
  constructor(root, viewer, onAction) {
    this.root = root;
    this.viewer = viewer;
    this.onAction = onAction;
    this.selected = new Set();
    this.anchor = null; // Shift 범위 선택의 기준점

    root.innerHTML = html`
      <div class="thumbs__head" data-head></div>
      <div class="thumbs__list" data-thumb-list></div>`;

    this.list = $('[data-thumb-list]', root);
    this.head = $('[data-head]', root);

    this._wire();
    this.refresh();
  }

  /** 뷰어가 썸네일을 그려 넣을 자리 */
  get listEl() {
    return this.list;
  }

  destroy() {
    this._removeDragListeners?.();
  }

  // ─────────────────────────────  선택  ─────────────────────────────

  get pageCount() {
    return this.viewer?.pageCount ?? 0;
  }

  select(page, { toggle = false, range = false } = {}) {
    if (range && this.anchor) {
      const [a, b] = [this.anchor, page].sort((x, y) => x - y);
      this.selected = new Set();
      for (let n = a; n <= b; n++) this.selected.add(n);
    } else if (toggle) {
      this.selected.has(page) ? this.selected.delete(page) : this.selected.add(page);
      this.anchor = page;
    } else {
      this.selected = new Set([page]);
      this.anchor = page;
    }
    this.refresh();
  }

  selectAll() {
    this.selected = new Set(Array.from({ length: this.pageCount }, (_, i) => i + 1));
    this.refresh();
  }

  clearSelection() {
    this.selected.clear();
    this.anchor = null;
    this.refresh();
  }

  /** 고른 페이지를 번호 순으로 */
  get pages() {
    return [...this.selected].sort((a, b) => a - b);
  }

  // ─────────────────────────────  그리기  ─────────────────────────────

  refresh() {
    const n = this.selected.size;
    const total = this.pageCount;

    this.head.innerHTML = n
      ? html`
          <div class="thumbs__count">
            <b>${n}장</b> 선택
            <button class="linkbtn" data-act="clear">해제</button>
          </div>
          <div class="thumbs__acts">
            <button class="icon-btn" data-act="rot-left" title="왼쪽으로 90° 돌리기">↺</button>
            <button class="icon-btn" data-act="rot-right" title="오른쪽으로 90° 돌리기">↻</button>
            <button class="icon-btn" data-act="duplicate" title="바로 뒤에 복제">⧉</button>
            <button class="icon-btn" data-act="extract" title="고른 쪽만 새 PDF로 뽑기">⬇</button>
            <button class="icon-btn" data-act="delete" title="삭제"
                    ${raw(n >= total ? 'disabled' : '')} style="color:var(--danger)">🗑</button>
          </div>`
      : html`
          <div class="thumbs__count">${total}쪽</div>
          <div class="thumbs__acts">
            <button class="linkbtn" data-act="all">전체 선택</button>
          </div>`;

    for (const el of this.list.children) {
      const p = Number(el.dataset.thumb);
      el.classList.toggle('is-selected', this.selected.has(p));
    }
  }

  // ─────────────────────────────  조작  ─────────────────────────────

  _wire() {
    this.head.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'clear') return this.clearSelection();
      if (act === 'all') return this.selectAll();
      this.onAction(act, this.pages);
    });

    this.list.addEventListener('pointerdown', (e) => this._onPointerDown(e));

    // 패널 빈 곳을 누르면 선택 해제
    this.root.addEventListener('pointerdown', (e) => {
      if (e.target === this.root || e.target === this.list) this.clearSelection();
    });

    document.addEventListener('keydown', (e) => {
      if (!this.selected.size) return;
      if (e.target.matches('input, textarea, select') || e.target.isContentEditable) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && this.root.contains(document.activeElement)) {
        e.preventDefault();
        return this.selectAll();
      }
      if (e.key === 'Delete' && this.selected.size < this.pageCount) {
        e.preventDefault();
        this.onAction('delete', this.pages);
      }
      if (e.key === 'Escape') this.clearSelection();
    });
  }

  _onPointerDown(e) {
    const thumb = e.target.closest('[data-thumb]');
    if (!thumb || e.button !== 0) return;
    const page = Number(thumb.dataset.thumb);

    // 고르기는 즉시 반영하되, 이미 고른 것 여러 개를 함께 끌 수 있어야 한다
    const keepSelection = this.selected.has(page) && this.selected.size > 1 && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if (!keepSelection) {
      this.select(page, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
    }

    const start = { x: e.clientX, y: e.clientY };
    let dragging = false;
    let marker = null;
    let dropAt = null;

    const move = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD) return;
        dragging = true;
        this.list.classList.add('is-dragging');
        marker = document.createElement('div');
        marker.className = 'thumbs__drop';
        this.list.appendChild(marker);
      }

      dropAt = this._dropIndexAt(ev.clientY);
      this._placeMarker(marker, dropAt);
    };

    const up = () => {
      window.removeEventListener('pointermove', move);
      this.list.classList.remove('is-dragging');
      marker?.remove();

      if (dragging && dropAt != null) {
        this.onAction('reorder', this.pages, { insertAt: dropAt });
      } else if (!dragging) {
        this.viewer.goToPage(page); // 그냥 눌렀으면 그 쪽으로 이동
      }
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    this._removeDragListeners = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }

  /** 화면 y 위치가 몇 번째 페이지 "사이"인지 (0 = 맨 앞, N = 맨 뒤) */
  _dropIndexAt(clientY) {
    const thumbs = [...this.list.querySelectorAll('[data-thumb]')];
    for (const [i, el] of thumbs.entries()) {
      const r = el.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) return i;
    }
    return thumbs.length;
  }

  _placeMarker(marker, index) {
    const thumbs = [...this.list.querySelectorAll('[data-thumb]')];
    const ref = thumbs[index];
    if (ref) {
      const r = ref.getBoundingClientRect();
      const lr = this.list.getBoundingClientRect();
      marker.style.top = `${r.top - lr.top + this.list.scrollTop - 4}px`;
    } else if (thumbs.length) {
      const r = thumbs.at(-1).getBoundingClientRect();
      const lr = this.list.getBoundingClientRect();
      marker.style.top = `${r.bottom - lr.top + this.list.scrollTop + 2}px`;
    }
  }
}

/**
 * 고른 페이지들을 insertAt 자리로 옮긴 뒤의 페이지 순서를 만든다.
 * @param total    전체 쪽수
 * @param moving   옮길 페이지 번호들 (오름차순)
 * @param insertAt 0 = 맨 앞, total = 맨 뒤
 * @returns 새 순서의 원본 페이지 번호 배열
 */
export function orderAfterMove(total, moving, insertAt) {
  const set = new Set(moving);
  const rest = [];
  for (let n = 1; n <= total; n++) if (!set.has(n)) rest.push(n);

  // insertAt 은 "옮기기 전" 기준이라, 앞쪽에서 빠져나간 개수만큼 당겨야 한다
  const removedBefore = moving.filter((n) => n <= insertAt).length;
  const at = Math.max(0, Math.min(insertAt - removedBefore, rest.length));

  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}
