/**
 * 주석 오버레이 — PDF 위에 얹는 편집 레이어.
 *
 * 원본 PDF는 절대 건드리지 않는다. 여기서 만든 것은 좌표 JSON으로만 저장되고,
 * 실제로 PDF에 구워지는 것은 결재가 끝난 뒤 서버가 한다.
 * 그래서 반려 후 되돌리기도 되고, 클라이언트가 만든 PDF를 믿을 필요도 없다.
 */
import { ANNOT } from '../../shared/constants.mjs';
import { esc } from '../ui.js';

const HANDLE_MIN = 8; // PDF pt 기준 최소 크기

export class AnnotationEditor {
  /**
   * @param viewer PdfViewer
   * @param opts.canEdit   내가 표시를 남길 수 있는가
   * @param opts.userId    내 사용자 id (남의 주석은 못 지우게)
   * @param opts.onChange  변경될 때마다 호출 (자동저장용)
   */
  constructor(viewer, { canEdit = false, userId = null, isAdmin = false, onChange = () => {} } = {}) {
    this.viewer = viewer;
    this.canEdit = canEdit;
    this.userId = userId;
    this.isAdmin = isAdmin;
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

  /** 서버로 보낼 형태 (임시 id는 빼고 보낸다 — 서버가 새로 발급) */
  toPayload() {
    return this.items.map((a, i) => ({
      id: a.id > 0 ? a.id : undefined,
      page: a.page,
      type: a.type,
      x: round(a.x), y: round(a.y), w: round(a.w), h: round(a.h),
      rotation: a.rotation ?? 0,
      z: i,
      data: a.data ?? {},
    }));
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

  select(id) {
    this.selectedId = id;
    for (const p of this.viewer.pages.values()) {
      for (const node of p.wrap.querySelectorAll('.annot')) {
        node.classList.toggle('is-selected', Number(node.dataset.id) === id);
      }
    }
    this.onSelect?.(this.items.find((a) => a.id === id) ?? null);
  }

  mine(a) {
    return this.isAdmin || (!a.locked && (a.author_id == null || a.author_id === this.userId));
  }

  remove(id) {
    const idx = this.items.findIndex((a) => a.id === id);
    if (idx < 0 || !this.mine(this.items[idx])) return;
    const [gone] = this.items.splice(idx, 1);
    this.select(null);
    this.renderPage(gone.page);
    this._changed();
  }

  clearPage(pageNo) {
    const before = this.items.length;
    this.items = this.items.filter((a) => a.page !== pageNo || !this.mine(a));
    if (this.items.length !== before) {
      this.renderPage(pageNo);
      this._changed();
    }
    return before - this.items.length;
  }

  _changed() {
    this.onChange(this.items);
  }

  _handleKey(e) {
    if (!this.canEdit || !this.selectedId) return;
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
      if (!a || !this.mine(a)) return;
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
    const node = document.createElement('div');
    node.className = 'annot';
    node.dataset.id = a.id;
    node.dataset.type = a.type;
    Object.assign(node.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });

    const editable = this.canEdit && this.mine(a);
    node.classList.toggle('is-selectable', editable);
    node.style.pointerEvents = editable ? 'auto' : 'none';
    if (a.id === this.selectedId) node.classList.add('is-selected');

    const d = a.data ?? {};

    switch (a.type) {
      case ANNOT.HIGHLIGHT:
        node.style.background = d.color ?? this.style.highlight;
        node.style.opacity = d.opacity ?? 0.35;
        node.style.mixBlendMode = 'multiply';
        break;

      case ANNOT.RECT:
        node.style.border = `${this.viewer.ptToPx(d.lineWidth ?? 1.6)}px solid ${d.stroke ?? this.style.color}`;
        if (d.fill) { node.style.background = d.fill; node.style.opacity = d.fillOpacity ?? 0.25; }
        break;

      case ANNOT.ELLIPSE:
        node.style.border = `${this.viewer.ptToPx(d.lineWidth ?? 1.6)}px solid ${d.stroke ?? this.style.color}`;
        node.style.borderRadius = '50%';
        if (d.fill) { node.style.background = d.fill; node.style.opacity = d.fillOpacity ?? 0.25; }
        break;

      case ANNOT.LINE:
      case ANNOT.ARROW:
        node.appendChild(this._svgLine(a, rect));
        break;

      case ANNOT.INK:
        node.appendChild(this._svgInk(a, rect));
        break;

      case ANNOT.IMAGE:
      case ANNOT.SIGN:
      case ANNOT.STAMP: {
        const img = document.createElement('img');
        img.className = 'annot__img';
        img.src = resolveImageSrc(d.dataUrl ?? d.src);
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
          font-size:${this.viewer.ptToPx(d.size ?? 12)}px;
          color:${d.color ?? '#111'};
          text-align:${d.align ?? 'left'};
          font-weight:${d.bold ? 700 : 400};
          line-height:${d.lineHeight ?? 1.35};
          padding:${a.type === ANNOT.TEXT ? this.viewer.ptToPx(d.padding ?? 3) : 0}px;`;
        inner.textContent = d.text ?? '';
        node.appendChild(inner);

        if (editable) {
          node.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            this._editText(a, inner);
          });
        }
        break;
      }
      default:
        return null;
    }

    if (editable && a.id === this.selectedId) {
      const handle = document.createElement('div');
      handle.className = 'annot__handle annot__handle--se';
      handle.dataset.resize = '1';
      node.appendChild(handle);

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

  _svgLine(a, rect) {
    const d = a.data ?? {};
    const svg = svgEl('svg', { width: rect.width, height: rect.height, style: 'overflow:visible' });
    // PDF는 위로 갈수록 y가 커지고 화면은 반대다. w/h 부호에 따라 시작·끝 모서리가 달라진다.
    const x1 = a.w >= 0 ? 0 : rect.width;
    const x2 = a.w >= 0 ? rect.width : 0;
    const y1 = a.h >= 0 ? rect.height : 0;
    const y2 = a.h >= 0 ? 0 : rect.height;
    const stroke = d.stroke ?? this.style.color;
    const width = Math.max(1, this.viewer.ptToPx(d.lineWidth ?? 1.6));

    svg.appendChild(svgEl('line', { x1, y1, x2, y2, stroke, 'stroke-width': width, 'stroke-linecap': 'round' }));

    if (a.type === ANNOT.ARROW) {
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = Math.max(7, width * 4);
      for (const spread of [Math.PI * 0.82, -Math.PI * 0.82]) {
        svg.appendChild(svgEl('line', {
          x1: x2, y1: y2,
          x2: x2 + head * Math.cos(ang + spread),
          y2: y2 + head * Math.sin(ang + spread),
          stroke, 'stroke-width': width, 'stroke-linecap': 'round',
        }));
      }
    }
    return svg;
  }

  _svgInk(a, rect) {
    const d = a.data ?? {};
    const pts = d.points ?? [];
    const svg = svgEl('svg', { width: rect.width, height: rect.height, style: 'overflow:visible' });
    if (pts.length < 2) return svg;

    // 저장된 절대 PDF 좌표를 이 상자 안의 상대 화면 좌표로 옮긴다
    const path = pts
      .map(([px, py], i) => {
        const p = this.viewer.toLayerRect(a.page, { x: px, y: py, w: 0, h: 0 });
        return `${i === 0 ? 'M' : 'L'}${(p.left - rect.left).toFixed(1)},${(p.top - rect.top).toFixed(1)}`;
      })
      .join(' ');

    svg.appendChild(svgEl('path', {
      d: path, fill: 'none',
      stroke: d.stroke ?? '#0d1a99',
      'stroke-width': Math.max(1, this.viewer.ptToPx(d.lineWidth ?? 1.8)),
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }));
    return svg;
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
    if (!this.canEdit || e.button !== 0) return;
    if (e.target.closest('.annot__del')) return;

    const pageNo = this.viewer.pageAt(e.clientX, e.clientY);
    if (!pageNo) return;

    const hit = e.target.closest('.annot');

    // 이미 있는 주석을 잡은 경우 → 이동 / 크기 조절
    if (hit && !this.tool) {
      const a = this.items.find((x) => x.id === Number(hit.dataset.id));
      if (!a || !this.mine(a)) return;
      this.select(a.id);
      if (document.activeElement?.isContentEditable) return;
      e.preventDefault();
      this._beginDrag(e, a, e.target.dataset.resize ? 'resize' : 'move');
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
        // 오른쪽-아래 손잡이: 화면 아래로 끌면 PDF y는 줄어든다
        a.w = Math.max(HANDLE_MIN, before.w + dx);
        a.h = Math.max(HANDLE_MIN, before.h - dy);
        a.y = before.y + Math.min(dy, before.h - HANDLE_MIN);
      }
      this.renderPage(a.page);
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

  /** 내 서명 / 도장 찍기 */
  _placeStamp(pageNo, at) {
    const kind = this.tool === ANNOT.SIGN ? 'sign' : 'stamp';
    const src = `user:${this.userId}:${kind}`;
    const size = kind === 'stamp' ? 46 : 78;
    const h = kind === 'stamp' ? 46 : 34;
    this._add({
      page: pageNo, type: this.tool,
      x: at.x - size / 2, y: at.y - h / 2, w: size, h,
      data: { src },
    });
    this.setTool(null);
  }

  async _placeImage(pageNo, at) {
    const file = await pickFile('image/png,image/jpeg');
    if (!file) return this.setTool(null);
    if (file.size > 2 * 1024 * 1024) {
      this.onError?.('이미지는 2MB 이하만 넣을 수 있습니다.');
      return this.setTool(null);
    }
    const dataUrl = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(file);
    });
    const dims = await imageSize(dataUrl);
    const w = 150;
    const h = (dims.height / dims.width) * w;
    this._add({ page: pageNo, type: ANNOT.IMAGE, x: at.x, y: at.y - h, w, h, data: { dataUrl } });
    this.setTool(null);
  }

  _add(partial) {
    const a = {
      id: this._nextTempId--,
      rotation: 0,
      z: this.items.length,
      author_id: this.userId,
      locked: 0,
      ...partial,
    };
    this.items.push(a);
    this.renderPage(a.page);
    this.select(a.id);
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

/** 'user:12:stamp' 같은 서버 참조를 실제 이미지 URL로 */
function resolveImageSrc(src) {
  if (!src) return '';
  const m = /^user:(\d+):(sign|stamp)$/.exec(src);
  if (m) return `/api/users/${m[1]}/${m[2]}`;
  const s = /^step:(\d+)$/.exec(src);
  if (s) return `/api/steps/${s[1]}/snapshot`;
  return src; // data:URL
}

const round = (v) => Math.round((Number(v) || 0) * 100) / 100;

function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

const imageSize = (src) =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 1, height: 1 });
    img.src = src;
  });

export { esc };
