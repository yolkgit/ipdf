/**
 * 주석 오버레이 — PDF 위에 얹는 편집 레이어.
 *
 * 편집하는 동안 원본 PDF는 건드리지 않는다. 표시는 좌표 JSON으로만 들고 있다가
 * 저장할 때 한 번에 굽는다(editor/export.js). 그래서 실행 취소가 자유롭고,
 * 저장하기 전까지는 원본이 그대로 남는다.
 */
import { ANNOT, IMAGE_TYPES, MAX_IMAGE_BYTES, ROTATABLE } from '../constants.js';
import { pickFile } from '../files.js';
import { mmToPt, widthMmOf } from '../stamplib.js';

/** 무엇을 찍을지 먼저 고르는 도구 — 이미 찍힌 것을 누르면 새로 찍지 않고 옮긴다 */
const STAMP_TOOLS = new Set([ANNOT.SIGN, ANNOT.STAMP]);

const HANDLE_MIN = 8; // PDF pt 기준 최소 크기

export class AnnotationEditor {
  /**
   * @param viewer PdfViewer
   * @param opts.onChange  편집이 끝날 때마다 호출 (실행취소 기록·저장 표시용)
   * @param opts.onLiveChange 끄는 중에도 계속 호출 (미리보기 갱신용)
   */
  constructor(viewer, { onChange = () => {} } = {}) {
    this.viewer = viewer;
    this.onChange = onChange;

    this.items = [];
    this.tool = null;
    this.style = {
      color: '#d32f2f',
      textColor: '#111111',
      highlight: '#ffe957',
      size: 12,
      lineWidth: 1.6,
      bg: '#ffffff',
    };
    this.selectedId = null;
    this.armedStamp = null; // 지금 찍기로 골라 둔 서명·도장
    this._nextTempId = -1;
    this._draft = null;

    this._onPointerDown = this._onPointerDown.bind(this);
    viewer.stage.addEventListener('pointerdown', this._onPointerDown);

    document.addEventListener('keydown', (this._onKey = (e) => this._handleKey(e)));
  }

  destroy() {
    this.viewer.stage.removeEventListener('pointerdown', this._onPointerDown);
    document.removeEventListener('keydown', this._onKey);
  }

  // ─────────────────────────────  상태  ─────────────────────────────

  setAnnotations(list) {
    this.items = (list ?? []).map((a) => ({ ...a, data: { ...(a.data ?? {}) } }));
    this.renderAll();
  }

  /** 저장(굽기)에 넘길 형태 */
  toPayload() {
    return this.items.map((a, i) => ({
      page: a.page,
      type: a.type,
      x: round(a.x), y: round(a.y), w: round(a.w), h: round(a.h),
      rotation: a.rotation ?? 0,
      z: i,
      data: a.data ?? {},
    }));
  }

  get count() {
    return this.items.length;
  }

  setTool(tool) {
    this.tool = tool;
    this.select(null);
    for (const p of this.viewer.pages.values()) {
      p.wrap.querySelector('.annotLayer')?.classList.toggle('is-drawing', !!tool);
      p.wrap.querySelector('.textLayer')?.classList.toggle('is-hidden', !!tool || !this.viewer.showText);
    }
  }

  setStyle(patch) {
    Object.assign(this.style, patch);
    const sel = this.items.find((a) => a.id === this.selectedId);
    if (!sel) return;
    // 선택된 주석이 있으면 바로 반영해 준다
    if (patch.color !== undefined && [ANNOT.RECT, ANNOT.ELLIPSE, ANNOT.LINE, ANNOT.ARROW, ANNOT.INK].includes(sel.type)) {
      sel.data.stroke = patch.color;
    }
    if (patch.textColor !== undefined && [ANNOT.TEXT, ANNOT.TEXTEDIT].includes(sel.type)) sel.data.color = patch.textColor;
    if (patch.highlight !== undefined && sel.type === ANNOT.HIGHLIGHT) sel.data.color = patch.highlight;
    if (patch.size !== undefined && [ANNOT.TEXT, ANNOT.TEXTEDIT].includes(sel.type)) sel.data.size = patch.size;
    if (patch.lineWidth !== undefined) sel.data.lineWidth = patch.lineWidth;
    this.renderPage(sel.page);
    this._changed();
  }

  /**
   * 표시를 고른다.
   * 크기 조절 손잡이와 삭제 단추는 고른 것에만 붙으므로, 클래스만 바꾸지 말고
   * 해당 페이지를 다시 그려야 한다. (안 그러면 방금 찍은 도장에 손잡이가 안 보인다)
   */
  select(id) {
    const prev = this.selectedId;
    if (prev === id) return;
    this.selectedId = id;

    const pages = new Set();
    for (const target of [prev, id]) {
      const item = this.items.find((a) => a.id === target);
      if (item) pages.add(item.page);
    }
    for (const page of pages) this.renderPage(page);

    this.onSelect?.(this.items.find((a) => a.id === id) ?? null);
  }

  remove(id) {
    const idx = this.items.findIndex((a) => a.id === id);
    if (idx < 0) return;
    const [gone] = this.items.splice(idx, 1);
    this.select(null);
    this.renderPage(gone.page);
    this._changed();
  }

  clearPage(pageNo) {
    const before = this.items.length;
    this.items = this.items.filter((a) => a.page !== pageNo);
    if (this.items.length !== before) {
      this.renderPage(pageNo);
      this._changed();
    }
    return before - this.items.length;
  }

  clearAll() {
    const n = this.items.length;
    this.items = [];
    this.select(null);
    this.renderAll();
    this._changed();
    return n;
  }

  /** 페이지가 지워지거나 순서가 바뀌었을 때 주석을 따라 옮긴다 */
  remapPages(pageMap) {
    const kept = [];
    let dropped = 0;
    for (const a of this.items) {
      const next = pageMap[a.page];
      if (next == null) { dropped++; continue; }
      kept.push({ ...a, page: next });
    }
    this.items = kept;
    this.select(null);
    this.renderAll();
    this._changed();
    return dropped;
  }

  _changed() {
    this.onChange(this.items);
  }

  _handleKey(e) {
    if (!this.selectedId) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.remove(this.selectedId);
    }
    if (e.key === 'Escape') this.select(null);

    // 방향키로 1pt(Shift면 10pt)씩 미세 조정
    const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (nudge) {
      e.preventDefault();
      const a = this.items.find((x) => x.id === this.selectedId);
      if (!a) return;
      const step = e.shiftKey ? 10 : 1;
      a.x += nudge[0] * step;
      a.y += nudge[1] * step;
      this.renderPage(a.page);
      this._changed();
    }
  }

  // ─────────────────────────────  그리기  ─────────────────────────────

  renderAll() {
    for (const n of this.viewer.pages.keys()) this.renderPage(n);
  }

  renderPage(pageNo) {
    const layer = this.viewer.layerOf(pageNo);
    if (!layer) return;

    layer.replaceChildren();
    layer.classList.toggle('is-drawing', !!this.tool);

    for (const a of this.items.filter((x) => x.page === pageNo)) {
      const rect = this.viewer.toLayerRect(pageNo, a);
      if (!rect) continue;
      const node = this._nodeFor(a, rect);
      if (node) layer.appendChild(node);
    }

    if (this._draft?.page === pageNo && this._draft.node) layer.appendChild(this._draft.node);
  }

  _nodeFor(a, rect) {
    const node = buildAnnotVisual(a, rect, {
      scale: this.viewer.scale,
      mapPoint: (x, y) => this.viewer.toLayerRect(a.page, { x, y, w: 0, h: 0 }),
      style: this.style,
    });
    if (!node) return null;

    node.dataset.id = a.id;
    node.classList.add('is-selectable');
    node.style.pointerEvents = 'auto';
    if (a.id === this.selectedId) node.classList.add('is-selected');

    // 글상자는 두 번 눌러 바로 고칠 수 있게
    const inner = node.querySelector('.annot__text');
    if (inner) {
      node.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this._editText(a, inner);
      });
    }

    if (a.id === this.selectedId) {
      const handle = document.createElement('div');
      handle.className = 'annot__handle annot__handle--se';
      handle.dataset.resize = '1';
      node.appendChild(handle);

      if (ROTATABLE.has(a.type)) {
        const rot = document.createElement('div');
        rot.className = 'annot__rotate';
        rot.dataset.rotate = '1';
        rot.title = '끌어서 회전 (Shift: 15°씩)';
        rot.textContent = '⟳';
        node.appendChild(rot);
      }

      const del = document.createElement('button');
      del.className = 'annot__del';
      del.type = 'button';
      del.textContent = '×';
      del.title = '삭제';
      del.addEventListener('pointerdown', (e) => e.stopPropagation());
      del.addEventListener('click', (e) => { e.stopPropagation(); this.remove(a.id); });
      node.appendChild(del);
    }

    return node;
  }

  /**
   * 쪽 미리보기(썸네일)에도 넣은 표시를 그린다.
   * 본문과 같은 buildAnnotVisual 을 쓰므로 모양이 어긋날 일이 없다.
   */
  renderThumbs() {
    if (!this.viewer.thumbsEl) return;

    for (const [pageNo] of this.viewer.thumbViewports ?? []) {
      const layer = this.viewer.thumbLayerOf(pageNo);
      if (!layer) continue;

      /*
       * 썸네일 캔버스는 내부 픽셀(예: 132px)보다 작게(예: 82px) 줄여 표시된다.
       * 좌표는 내부 픽셀 기준으로 계산하므로, 겹쳐 그리는 층을 통째로 줄여 맞춘다.
       * 이렇게 해야 글자 크기·선 굵기까지 한 번에 따라 줄어든다.
       */
      const canvas = layer.parentElement?.querySelector('canvas');
      if (!canvas?.width || !canvas.clientWidth) continue;
      const shrink = canvas.clientWidth / canvas.width;
      Object.assign(layer.style, {
        width: `${canvas.width}px`,
        height: `${canvas.height}px`,
        transform: `scale(${shrink})`,
        transformOrigin: '0 0',
      });

      layer.replaceChildren();
      for (const a of this.items.filter((x) => x.page === pageNo)) {
        const rect = this.viewer.toThumbRect(pageNo, a);
        if (!rect) continue;
        const node = buildAnnotVisual(a, rect, {
          scale: this.viewer.thumbScaleOf(pageNo),
          mapPoint: (x, y) => this.viewer.toThumbRect(pageNo, { x, y, w: 0, h: 0 }),
          style: this.style,
        });
        if (node) layer.appendChild(node);
      }
    }
  }

  /** 텍스트 상자를 그 자리에서 고친다 */
  _editText(a, inner) {
    inner.contentEditable = 'plaintext-only';
    inner.spellcheck = false;
    inner.focus();

    const range = document.createRange();
    range.selectNodeContents(inner);
    getSelection().removeAllRanges();
    getSelection().addRange(range);

    const finish = () => {
      inner.contentEditable = 'false';
      const text = inner.innerText.replace(/ /g, ' ').trimEnd();
      if (text !== (a.data.text ?? '')) {
        a.data.text = text;
        this._changed();
      }
      if (!text.trim() && a.type === ANNOT.TEXT) this.remove(a.id);
      inner.removeEventListener('blur', finish);
    };
    inner.addEventListener('blur', finish);
    inner.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') inner.blur();
    });
  }

  // ─────────────────────────────  포인터 조작  ─────────────────────────────

  _onPointerDown(e) {
    if (e.button !== 0) return;
    if (e.target.closest('.annot__del')) return;

    const pageNo = this.viewer.pageAt(e.clientX, e.clientY);
    if (!pageNo) return;

    const hit = e.target.closest('.annot');
    const onHandle = !!e.target.dataset.resize;
    const isSelected = hit && Number(hit.dataset.id) === this.selectedId;

    /*
     * 이미 있는 표시를 잡았으면 새로 그리지 않고 그것을 옮긴다.
     * 도구가 켜져 있어도 아래 경우에는 이동이 우선이다:
     *   - 크기 조절 손잡이를 잡았을 때
     *   - 방금 놓아서 선택돼 있는 것을 잡았을 때  ← 찍고 바로 위치를 미세조정하는 흐름
     *   - 서명·도장 도구로 이미 찍힌 도장을 눌렀을 때 (한 번 고르면 도구가 계속 켜져 있어서,
     *     이걸 안 하면 도장을 눌러도 그 위에 또 찍히기만 한다)
     * 사각형·형광펜처럼 끌어서 그리는 도구는 기존 표시 위에 겹쳐 그릴 일이 있으므로 그대로 둔다.
     */
    const onRotate = !!e.target.dataset.rotate;
    const hitIsStamp = STAMP_TOOLS.has(hit?.dataset.type);
    const preferMove =
      !this.tool || onHandle || onRotate || isSelected || (STAMP_TOOLS.has(this.tool) && hitIsStamp);

    if (hit && preferMove) {
      const a = this.items.find((x) => x.id === Number(hit.dataset.id));
      if (!a) return;
      this.select(a.id);
      if (document.activeElement?.isContentEditable) return;
      e.preventDefault();
      if (onRotate) this._beginRotate(e, a);
      else this._beginDrag(e, a, onHandle ? 'resize' : 'move');
      return;
    }

    if (!this.tool) {
      this.select(null);
      return;
    }

    e.preventDefault();
    const start = this.viewer.toPdfPoint(pageNo, e.clientX, e.clientY);
    if (!start) return;

    if (this.tool === ANNOT.INK) return this._beginInk(e, pageNo, start);
    if (this.tool === ANNOT.TEXT) return this._placeText(pageNo, start);
    if (this.tool === ANNOT.SIGN || this.tool === ANNOT.STAMP) return this._placeStamp(pageNo, start);
    if (this.tool === ANNOT.IMAGE) return this._placeImage(pageNo, start);

    this._beginCreate(e, pageNo, start);
  }

  _beginDrag(e, a, mode) {
    const layer = this.viewer.layerOf(a.page);
    const origin = this.viewer.toPdfPoint(a.page, e.clientX, e.clientY);
    const before = { x: a.x, y: a.y, w: a.w, h: a.h, points: a.data.points?.map((p) => [...p]) };

    const move = (ev) => {
      const now = this.viewer.toPdfPoint(a.page, ev.clientX, ev.clientY);
      if (!now) return;
      const dx = now.x - origin.x;
      const dy = now.y - origin.y;

      if (mode === 'move') {
        a.x = before.x + dx;
        a.y = before.y + dy;
        if (before.points) a.data.points = before.points.map(([px, py]) => [px + dx, py + dy]);
      } else {
        // 돌아가 있으면 끈 거리를 상자의 국소 좌표로 되돌려야 손잡이가 손을 따라온다
        const rad = toPdfRad(a.rotation);
        const [ldx, ldy] = rotateVec(dx, dy, -rad);

        // 오른쪽-아래 손잡이: 화면 아래로 끌면 상자 국소 y는 줄어든다
        let w = Math.max(HANDLE_MIN, before.w + ldx);
        let h = Math.max(HANDLE_MIN, before.h - ldy);

        // 도장·서명·이미지는 원본 비율을 지킨다 (찌그러지면 보기 흉하다).
        // Shift 를 누르고 있으면 자유롭게 늘린다.
        if (IMAGE_TYPES.has(a.type) && !ev.shiftKey && before.w && before.h) {
          h = Math.max(HANDLE_MIN, w * (before.h / before.w));
        }

        // 왼쪽-위 모서리는 제자리에 두고 크기만 바뀌게 한다 (회전 중에도 자연스럽도록)
        const anchor = cornerOf(before, a.rotation, -1, +1);
        const c = rotateVec(-w / 2, +h / 2, rad);
        a.w = w;
        a.h = h;
        a.x = anchor.x - c[0] - w / 2;
        a.y = anchor.y - c[1] - h / 2;
      }
      this.renderPage(a.page);
      this.onSelect?.(a); // 끄는 동안에도 크기를 보여 주기 위해
    };

    const up = () => {
      layer.releasePointerCapture?.(e.pointerId);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      this._changed();
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  }

  /**
   * 회전 — 가운데를 축으로, 포인터가 가리키는 방향을 따라간다.
   * Shift 를 누르면 15°씩 딱딱 맞춰진다.
   */
  _beginRotate(e, a) {
    const center = this._centerOnScreen(a);
    const startAngle = Math.atan2(e.clientY - center.y, e.clientX - center.x);
    const base = a.rotation ?? 0;

    const move = (ev) => {
      const now = Math.atan2(ev.clientY - center.y, ev.clientX - center.x);
      // 화면은 y축이 아래로 향하므로 각도가 시계방향으로 늘어난다 — 저장하는 각도와 같은 방향
      let deg = base + ((now - startAngle) * 180) / Math.PI;
      if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
      a.rotation = Math.round(((deg % 360) + 360) % 360);
      this.renderPage(a.page);
      this.onSelect?.(a);
    };

    const up = () => {
      window.removeEventListener('pointermove', move);
      this._changed();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  }

  /** 표시의 가운데가 화면(뷰포트) 어디인지 */
  _centerOnScreen(a) {
    const layer = this.viewer.layerOf(a.page);
    const box = layer.getBoundingClientRect();
    const rect = this.viewer.toLayerRect(a.page, a);
    return { x: box.left + rect.left + rect.width / 2, y: box.top + rect.top + rect.height / 2 };
  }

  _beginCreate(e, pageNo, start) {
    const type = this.tool;
    const draftNode = document.createElement('div');
    draftNode.className = 'annot';
    draftNode.style.pointerEvents = 'none';
    this._draft = { page: pageNo, node: draftNode };
    this.viewer.layerOf(pageNo)?.appendChild(draftNode);

    const stroke = type === ANNOT.HIGHLIGHT ? this.style.highlight : this.style.color;
    draftNode.style.border = type === ANNOT.HIGHLIGHT ? 'none' : `2px dashed ${stroke}`;
    if (type === ANNOT.HIGHLIGHT) { draftNode.style.background = stroke; draftNode.style.opacity = '.35'; }
    if (type === ANNOT.ELLIPSE) draftNode.style.borderRadius = '50%';

    const move = (ev) => {
      const now = this.viewer.toPdfPoint(pageNo, ev.clientX, ev.clientY);
      if (!now) return;
      const box = normalize(start, now, type);
      const rect = this.viewer.toLayerRect(pageNo, box);
      Object.assign(draftNode.style, {
        left: `${rect.left}px`, top: `${rect.top}px`,
        width: `${rect.width}px`, height: `${rect.height}px`,
      });
      this._draft.box = box;
    };

    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      draftNode.remove();
      const box = this._draft?.box;
      this._draft = null;

      const tiny = !box || (Math.abs(box.w) < 4 && Math.abs(box.h) < 4);
      if (tiny) return; // 그냥 클릭한 것으로 보고 아무것도 만들지 않는다

      this._add({ page: pageNo, type, ...box, data: this._defaultData(type) });
      ev.preventDefault();
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  }

  /** 손글씨 — Apple Pencil 필압을 굵기에 반영한다 */
  _beginInk(e, pageNo, start) {
    const points = [[start.x, start.y]];
    const pressures = [e.pressure || 0.5];
    const layer = this.viewer.layerOf(pageNo);

    const svg = svgEl('svg', { style: 'position:absolute;inset:0;overflow:visible;pointer-events:none' });
    const path = svgEl('path', {
      fill: 'none', stroke: this.style.color,
      'stroke-width': Math.max(1, this.viewer.ptToPx(this.style.lineWidth)),
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    });
    svg.appendChild(path);
    layer.appendChild(svg);

    // SVG가 레이어 전체(inset:0)를 덮고 있으므로 레이어 기준 좌표를 그대로 쓴다
    const redraw = () => {
      path.setAttribute('d', points.map(([px, py], i) => {
        const p = this.viewer.toLayerRect(pageNo, { x: px, y: py, w: 0, h: 0 });
        return `${i === 0 ? 'M' : 'L'}${p.left.toFixed(1)},${p.top.toFixed(1)}`;
      }).join(' '));
    };

    const move = (ev) => {
      // coalesced 이벤트를 쓰면 빠르게 그어도 선이 각지지 않는다
      const events = ev.getCoalescedEvents?.() ?? [ev];
      for (const p of events) {
        const pt = this.viewer.toPdfPoint(pageNo, p.clientX, p.clientY);
        if (!pt) continue;
        const [lx, ly] = points.at(-1);
        if (Math.hypot(pt.x - lx, pt.y - ly) < 0.6) continue; // 너무 촘촘한 점은 버린다
        points.push([pt.x, pt.y]);
        if (p.pressure) pressures.push(p.pressure);
      }
      redraw();
    };

    const up = () => {
      window.removeEventListener('pointermove', move);
      svg.remove();
      if (points.length < 2) return;

      const xs = points.map((p) => p[0]);
      const ys = points.map((p) => p[1]);
      const avgPressure = pressures.reduce((a, b) => a + b, 0) / pressures.length;

      this._add({
        page: pageNo,
        type: ANNOT.INK,
        x: Math.min(...xs), y: Math.min(...ys),
        w: Math.max(...xs) - Math.min(...xs) || 1,
        h: Math.max(...ys) - Math.min(...ys) || 1,
        data: {
          points,
          stroke: this.style.color,
          // 필압이 잡히는 기기(Apple Pencil)에서는 굵기에 반영, 아니면 설정값 그대로
          lineWidth: +(this.style.lineWidth * (avgPressure > 0 && avgPressure !== 0.5 ? 0.6 + avgPressure : 1)).toFixed(2),
        },
      });
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  }

  _placeText(pageNo, at) {
    const w = 190;
    const h = 46;
    const a = this._add({
      page: pageNo, type: ANNOT.TEXT,
      x: at.x, y: at.y - h, w, h,
      data: { text: '', size: this.style.size, color: this.style.textColor, align: 'left', padding: 3 },
    });
    // 만들자마자 바로 입력할 수 있게
    requestAnimationFrame(() => {
      const inner = this.viewer.layerOf(pageNo)?.querySelector(`[data-id="${a.id}"] .annot__text`);
      if (inner) this._editText(a, inner);
    });
  }

  /**
   * 골라 둔 서명 / 도장 찍기.
   * 여러 곳에 연달아 찍는 일이 흔하므로 도구를 풀지 않는다 (Esc 로 해제).
   */
  async _placeStamp(pageNo, at) {
    const kind = this.tool === ANNOT.SIGN ? 'sign' : 'stamp';
    const item = this.armedStamp?.kind === kind ? this.armedStamp : null;
    if (!item) {
      this.onNeedStamp?.(kind); // 아직 고르지 않았으면 고르는 창을 띄운다
      this.setTool(null);
      return;
    }

    const { width, height } = await imageSize(item.dataUrl);
    // 보관함에 정해 둔 크기(mm)대로 찍는다. 찍은 뒤 손잡이로 더 조절할 수 있다.
    const w = mmToPt(widthMmOf(item));
    const h = (height / width) * w;

    this._add({
      page: pageNo, type: this.tool,
      x: at.x - w / 2, y: at.y - h / 2, w, h,
      data: { dataUrl: item.dataUrl, name: item.name },
    });
  }

  /** 찍을 서명·도장을 정한다 (null 이면 해제) */
  armStamp(item) {
    this.armedStamp = item ?? null;
  }

  async _placeImage(pageNo, at) {
    const file = await pickFile('image/png,image/jpeg');
    if (!file) return this.setTool(null);
    if (file.size > MAX_IMAGE_BYTES) {
      this.onError?.(`이미지는 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 이하만 넣을 수 있습니다.`);
      return this.setTool(null);
    }
    const dataUrl = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(file);
    });
    const dims = await imageSize(dataUrl);
    // 페이지 너비의 절반 정도로 시작해 조절하기 편하게
    const w = Math.min(240, this.viewer.pageSize(pageNo).width * 0.45);
    const h = (dims.height / dims.width) * w;
    this._add({ page: pageNo, type: ANNOT.IMAGE, x: at.x, y: at.y - h, w, h, data: { dataUrl } });
    this.setTool(null);
  }

  _add(partial) {
    const a = {
      id: this._nextTempId--,
      rotation: 0,
      z: this.items.length,
      ...partial,
    };
    this.items.push(a);
    this.select(a.id); // 선택하면서 페이지를 다시 그린다 (손잡이가 함께 붙는다)
    this.renderPage(a.page);
    this._changed();
    return a;
  }

  _defaultData(type) {
    switch (type) {
      case ANNOT.HIGHLIGHT: return { color: this.style.highlight, opacity: 0.35 };
      case ANNOT.TEXTEDIT: return { text: '', size: this.style.size, color: this.style.textColor, bg: this.style.bg };
      default: return { stroke: this.style.color, lineWidth: this.style.lineWidth };
    }
  }
}

// ─────────────────────────────  도우미  ─────────────────────────────

function normalize(a, b, type) {
  // 선·화살표는 방향이 의미가 있으므로 뒤집지 않는다
  if (type === ANNOT.LINE || type === ANNOT.ARROW) {
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  }
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}

function svgEl(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// ─────────────────────────────  표시 그리기 (본문·썸네일 공용)  ─────────────────────────────

const FALLBACK_STYLE = { color: '#d32f2f', highlight: '#ffe957', textColor: '#111111' };

/**
 * 표시 하나를 화면 요소로 만든다. 손잡이·이벤트 같은 편집 기능은 붙이지 않는다.
 *
 * 본문과 썸네일이 같은 함수를 쓰게 해서 모양이 어긋나지 않도록 한다.
 * 크기가 다를 뿐이므로 배율(scale)과 점 변환(mapPoint)만 다르게 넘긴다.
 *
 * @param a        표시 (PDF 좌표)
 * @param rect     이 표시가 놓일 자리 {left, top, width, height}
 * @param scale    pt → px 배율
 * @param mapPoint PDF 좌표 한 점을 화면 좌표로 (손글씨 선에 쓰인다)
 */
export function buildAnnotVisual(a, rect, { scale, mapPoint, style = FALLBACK_STYLE }) {
  const px = (pt) => pt * scale;
  const d = a.data ?? {};

  const node = document.createElement('div');
  node.className = 'annot';
  node.dataset.type = a.type;
  Object.assign(node.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });

  // 회전은 화면에서도 가운데를 축으로 돌린다 (draw.js 가 PDF에 그릴 때와 같은 기준)
  if (a.rotation) {
    node.style.transform = `rotate(${a.rotation}deg)`;
    node.style.transformOrigin = '50% 50%';
  }

  switch (a.type) {
    case ANNOT.HIGHLIGHT:
      node.style.background = d.color ?? style.highlight;
      node.style.opacity = d.opacity ?? 0.35;
      node.style.mixBlendMode = 'multiply';
      break;

    case ANNOT.RECT:
      node.style.border = `${px(d.lineWidth ?? 1.6)}px solid ${d.stroke ?? style.color}`;
      if (d.fill) { node.style.background = d.fill; node.style.opacity = d.fillOpacity ?? 0.25; }
      break;

    case ANNOT.ELLIPSE:
      node.style.border = `${px(d.lineWidth ?? 1.6)}px solid ${d.stroke ?? style.color}`;
      node.style.borderRadius = '50%';
      if (d.fill) { node.style.background = d.fill; node.style.opacity = d.fillOpacity ?? 0.25; }
      break;

    case ANNOT.LINE:
    case ANNOT.ARROW: {
      const svg = svgEl('svg', { width: rect.width, height: rect.height, style: 'overflow:visible' });
      // PDF는 위로 갈수록 y가 커지고 화면은 반대다. w/h 부호에 따라 시작·끝 모서리가 달라진다.
      const x1 = a.w >= 0 ? 0 : rect.width;
      const x2 = a.w >= 0 ? rect.width : 0;
      const y1 = a.h >= 0 ? rect.height : 0;
      const y2 = a.h >= 0 ? 0 : rect.height;
      const stroke = d.stroke ?? style.color;
      const width = Math.max(0.5, px(d.lineWidth ?? 1.6));

      svg.appendChild(svgEl('line', { x1, y1, x2, y2, stroke, 'stroke-width': width, 'stroke-linecap': 'round' }));

      if (a.type === ANNOT.ARROW) {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(4, width * 4);
        for (const spread of [Math.PI * 0.82, -Math.PI * 0.82]) {
          svg.appendChild(svgEl('line', {
            x1: x2, y1: y2,
            x2: x2 + head * Math.cos(ang + spread),
            y2: y2 + head * Math.sin(ang + spread),
            stroke, 'stroke-width': width, 'stroke-linecap': 'round',
          }));
        }
      }
      node.appendChild(svg);
      break;
    }

    case ANNOT.INK: {
      const pts = d.points ?? [];
      const svg = svgEl('svg', { width: rect.width, height: rect.height, style: 'overflow:visible' });
      if (pts.length >= 2 && mapPoint) {
        // 저장된 절대 PDF 좌표를 이 상자 안의 상대 화면 좌표로 옮긴다
        const path = pts.map(([ptx, pty], i) => {
          const p = mapPoint(ptx, pty);
          return `${i === 0 ? 'M' : 'L'}${(p.left - rect.left).toFixed(1)},${(p.top - rect.top).toFixed(1)}`;
        }).join(' ');
        svg.appendChild(svgEl('path', {
          d: path, fill: 'none',
          stroke: d.stroke ?? '#0d1a99',
          'stroke-width': Math.max(0.5, px(d.lineWidth ?? 1.8)),
          'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        }));
      }
      node.appendChild(svg);
      break;
    }

    case ANNOT.IMAGE:
    case ANNOT.SIGN:
    case ANNOT.STAMP: {
      const img = document.createElement('img');
      img.className = 'annot__img';
      img.src = d.dataUrl ?? d.src ?? '';
      img.alt = a.type === ANNOT.STAMP ? '도장' : a.type === ANNOT.SIGN ? '서명' : '이미지';
      img.draggable = false;
      node.appendChild(img);
      break;
    }

    case ANNOT.TEXTEDIT:
    case ANNOT.TEXT: {
      if (a.type === ANNOT.TEXTEDIT) node.style.background = d.bg ?? '#ffffff';
      else if (d.boxFill) node.style.background = d.boxFill;

      const inner = document.createElement('div');
      inner.className = 'annot__text';
      inner.style.cssText = `
        font-size:${px(d.size ?? 12)}px;
        color:${d.color ?? style.textColor};
        text-align:${d.align ?? 'left'};
        font-weight:${d.bold ? 700 : 400};
        line-height:${d.lineHeight ?? 1.35};
        padding:${a.type === ANNOT.TEXT ? px(d.padding ?? 3) : 0}px;`;
      inner.textContent = d.text ?? '';
      node.appendChild(inner);
      break;
    }

    default:
      return null; // 모르는 종류는 그리지 않는다 (구버전 데이터 대비)
  }

  return node;
}

const round = (v) => Math.round((Number(v) || 0) * 100) / 100;

// ─────────────────────────────  회전 계산  ─────────────────────────────
// 화면 각도(시계, °) ↔ PDF 각도(반시계, 라디안). draw.js 와 같은 약속을 쓴다.

const toPdfRad = (deg) => (-(Number(deg) || 0) * Math.PI) / 180;

/** 벡터를 rad(반시계) 만큼 돌린다 */
const rotateVec = (x, y, rad) => [
  x * Math.cos(rad) - y * Math.sin(rad),
  x * Math.sin(rad) + y * Math.cos(rad),
];

/**
 * 상자의 한 모서리가 페이지 어디에 있는지.
 * sx,sy 는 가운데 기준 방향 (-1 또는 +1). 예: (-1,+1) = 왼쪽 위.
 */
function cornerOf(box, deg, sx, sy) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const [dx, dy] = rotateVec((sx * box.w) / 2, (sy * box.h) / 2, toPdfRad(deg));
  return { x: cx + dx, y: cy + dy };
}

const imageSize = (src) =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 1, height: 1 });
    img.src = src;
  });
