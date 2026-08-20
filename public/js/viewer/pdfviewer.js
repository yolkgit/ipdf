/**
 * pdf.js 래퍼.
 *
 * 좌표계가 이 앱의 핵심이라 변환은 전부 여기 모아 둔다.
 *   화면(CSS px) ↔ PDF 사용자 공간(pt, 좌하단 원점, 페이지 회전 적용 전)
 * 주석은 항상 PDF 좌표로 저장되므로 확대·회전·기기가 달라도 같은 자리에 찍힌다.
 */
import { GlobalWorkerOptions, TextLayer, getDocument, setLayerDimensions } from 'pdfjs';

GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';

const ASSETS = {
  cMapUrl: '/vendor/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
  wasmUrl: '/vendor/pdfjs/wasm/',
  iccUrl: '/vendor/pdfjs/iccs/',
  // PDF에 심어진 자바스크립트는 절대 실행하지 않는다 (악성 PDF 방어)
  enableScripting: false,
  enableXfa: false,
};

const ZOOM_MIN = 0.2;
const ZOOM_MAX = 6;

export class PdfViewer {
  constructor(stage, { thumbs = null, onPageChange, onScaleChange, onRendered, onThumbRendered, onLayoutChange } = {}) {
    this.stage = stage;
    this.thumbsEl = thumbs;
    this.onPageChange = onPageChange;
    this.onScaleChange = onScaleChange;
    this.onRendered = onRendered;
    this.onThumbRendered = onThumbRendered;
    this.onLayoutChange = onLayoutChange;

    this.pdf = null;
    this.pageCount = 0;
    this.scale = 1;
    this.zoomMode = 'fit-width'; // fit-width | fit-page | number
    this.rotation = 0; // 화면에서만 도는 각도 (원본은 그대로)
    this.layoutMode = 'continuous'; // continuous | single | facing
    this.currentPage = 1;
    this.showText = true;

    /** @type {Map<number, {wrap:HTMLElement, canvas:HTMLCanvasElement, viewport:any, task:any, textDone:boolean}>} */
    this.pages = new Map();
    /** 썸네일의 좌표계 — 넣은 표시를 겹쳐 그릴 때 쓴다 */
    this.thumbViewports = new Map();
    this._destroyed = false;
    this._renderQueue = new Set();
  }

  // ─────────────────────────────  로드  ─────────────────────────────

  async load(source) {
    // 이전 문서에서 만든 페이지 객체·렌더 상태를 반드시 버려야 한다.
    // 남겨 두면 페이지를 지우거나 돌린 뒤에도 예전 페이지가 그대로 보인다.
    this._proxies?.clear();
    for (const p of this.pages.values()) p.task?.cancel();
    this.pages.clear();
    this._renderQueue.clear();
    this.loadingTask?.destroy?.();

    const params = typeof source === 'string' ? { url: source } : { data: source };
    this.loadingTask = getDocument({ ...ASSETS, ...params });
    this.pdf = await this.loadingTask.promise;
    this.pageCount = this.pdf.numPages;
    this.currentPage = Math.min(this.currentPage, this.pageCount) || 1;

    await this.layout();
    this._wireScroll();
    this._wirePinch();
    if (this.thumbsEl) this._renderThumbs();
    return this.pdf;
  }

  destroy() {
    this._destroyed = true;
    this._io?.disconnect();
    for (const p of this.pages.values()) p.task?.cancel();
    this.pages.clear();
    this.thumbViewports.clear();
    this._proxies?.clear();
    this._renderQueue.clear();
    this.loadingTask?.destroy?.();
    this.pdf = null;
  }

  // ─────────────────────────────  배치 / 확대  ─────────────────────────────

  /**
   * 이 페이지를 화면에 놓을 때의 각도.
   *
   * ⚠ getViewport 에 rotation 을 넘기면 페이지 자체의 회전값(/Rotate)을 **덮어쓴다**.
   * 그래서 페이지의 원래 각도에 화면 회전을 더해서 넘겨야 한다.
   * 이걸 빠뜨리면 페이지를 돌려도 본문은 그대로이고 썸네일만 도는 일이 생긴다.
   */
  _angleOf(page) {
    return (((page.rotate ?? 0) + this.rotation) % 360 + 360) % 360;
  }

  /**
   * 배율 계산 — 가장 넓은 페이지를 기준으로 삼는다.
   * 한 장만 90° 돌아가 있으면 그 페이지가 가로로 길어지므로, 1쪽만 보고 정하면 넘친다.
   */
  _computeScale(viewports) {
    if (typeof this.zoomMode === 'number') return this.zoomMode;

    const pad = 36;
    const availW = this.stage.clientWidth - pad;
    const availH = this.stage.clientHeight - pad;
    if (availW <= 0 || !viewports.length) return 1;

    const maxW = Math.max(...viewports.map((v) => v.width));
    const maxH = Math.max(...viewports.map((v) => v.height));

    const byWidth = availW / maxW;
    if (this.zoomMode === 'fit-page') return Math.min(byWidth, availH / maxH);
    return byWidth;
  }

  /** 페이지 자리(placeholder)를 만들고 보이는 것만 그린다 */
  async layout() {
    if (!this.pdf) return;

    // 배율을 정하려면 모든 페이지 크기를 알아야 하므로 먼저 배율 1로 재 본다
    const proxies = [];
    const base = [];
    for (let n = 1; n <= this.pageCount; n++) {
      const page = await this._pageProxy(n);
      proxies.push(page);
      base.push(page.getViewport({ scale: 1, rotation: this._angleOf(page) }));
    }

    this.scale = clamp(this._computeScale(base), ZOOM_MIN, ZOOM_MAX);
    this.onScaleChange?.(this.scale);

    const frag = document.createDocumentFragment();
    const keep = new Map();

    for (let n = 1; n <= this.pageCount; n++) {
      const page = proxies[n - 1];
      const viewport = page.getViewport({ scale: this.scale, rotation: this._angleOf(page) });

      let entry = this.pages.get(n);
      if (!entry) {
        const wrap = document.createElement('div');
        wrap.className = 'pagewrap';
        wrap.dataset.page = n;
        wrap.innerHTML = `<canvas></canvas><div class="textLayer"></div><div class="annotLayer" data-annot-layer="${n}"></div>
                          <div class="pagewrap__num">${n} / ${this.pageCount}</div>`;
        entry = { wrap, canvas: wrap.querySelector('canvas'), viewport, task: null, rendered: false, textDone: false };
      }

      entry.viewport = viewport;
      entry.rendered = false;
      entry.textDone = false;
      entry.wrap.style.width = `${Math.floor(viewport.width)}px`;
      entry.wrap.style.height = `${Math.floor(viewport.height)}px`;
      entry.canvas.style.width = `${Math.floor(viewport.width)}px`;
      entry.canvas.style.height = `${Math.floor(viewport.height)}px`;

      keep.set(n, entry);

      // 두 장씩 보기는 짝을 지어 한 줄에 넣는다
      if (this.layoutMode === 'facing') {
        if (n % 2 === 1) {
          const row = document.createElement('div');
          row.className = 'pagerow';
          frag.appendChild(row);
        }
        frag.lastChild.appendChild(entry.wrap);
      } else {
        frag.appendChild(entry.wrap);
      }
    }

    this.pages = keep;
    this.stage.dataset.layout = this.layoutMode;
    this.stage.replaceChildren(frag);
    this._applySingleVisibility();
    this._observeVisible();
    // IntersectionObserver 만 믿지 않는다 — 첫 화면이 빈 채로 남는 일이 없도록 직접 한 번 그린다
    this._renderVisibleNow();
  }

  /** 한 장씩 보기에서는 지금 쪽만 남기고 감춘다 */
  _applySingleVisibility() {
    const single = this.layoutMode === 'single';
    for (const [n, entry] of this.pages) {
      entry.wrap.hidden = single && n !== this.currentPage;
    }
  }

  /** 지금 화면에 걸쳐 있는 페이지를 즉시 그린다 */
  _renderVisibleNow() {
    const top = this.stage.scrollTop - 300;
    const bottom = this.stage.scrollTop + this.stage.clientHeight + 300;
    let any = false;
    for (const [n, entry] of this.pages) {
      const y = entry.wrap.offsetTop;
      if (y + entry.wrap.offsetHeight >= top && y <= bottom) {
        this._renderPage(n);
        any = true;
      }
    }
    // 스테이지 높이를 아직 못 잡은 상황(레이아웃 전)이라면 최소한 첫 장은 그린다
    if (!any && this.pages.size) this._renderPage(this.currentPage);
  }

  setZoom(mode) {
    const before = this.currentPage;
    this.zoomMode = typeof mode === 'number' ? clamp(mode, ZOOM_MIN, ZOOM_MAX) : mode;
    return this.layout().then(() => this.goToPage(before, { smooth: false }));
  }

  zoomBy(factor) {
    return this.setZoom(clamp(this.scale * factor, ZOOM_MIN, ZOOM_MAX));
  }

  async rotateView(delta = 90) {
    this.rotation = (this.rotation + delta + 360) % 360;
    await this.layout();
    if (this.thumbsEl) this._renderThumbs(); // 썸네일도 같은 각도로 다시 그린다
  }

  /**
   * 페이지를 늘어놓는 방식.
   *   continuous 죽 이어서 (기본)
   *   single     한 번에 한 장만
   *   facing     책처럼 두 장씩 나란히
   */
  async setLayoutMode(mode) {
    if (!['continuous', 'single', 'facing'].includes(mode) || mode === this.layoutMode) return;
    const keep = this.currentPage;
    this.layoutMode = mode;
    this.stage.dataset.layout = mode;
    await this.layout();
    this.goToPage(keep, { smooth: false });
    this.onLayoutChange?.(mode);
  }

  toggleTextLayer(on = !this.showText) {
    this.showText = on;
    for (const p of this.pages.values()) {
      p.wrap.querySelector('.textLayer')?.classList.toggle('is-hidden', !on);
    }
  }

  goToPage(n, { smooth = true } = {}) {
    const page = clamp(Math.round(n), 1, this.pageCount);
    const entry = this.pages.get(page);
    if (!entry) return;

    // 한 장씩 보기는 스크롤이 아니라 보이는 쪽을 갈아 끼운다
    if (this.layoutMode === 'single') {
      if (page !== this.currentPage) {
        this.currentPage = page;
        this._applySingleVisibility();
        this._highlightThumb(page);
        this.onPageChange?.(page);
      }
      this.stage.scrollTo({ top: 0, behavior: 'auto' });
      this._renderVisibleNow();
      return;
    }

    this.stage.scrollTo({ top: entry.wrap.offsetTop - 12, behavior: smooth ? 'smooth' : 'auto' });
  }

  /** 앞뒤 쪽으로 (한 장씩·두 장씩 보기에서 쓴다) */
  step(delta) {
    const jump = this.layoutMode === 'facing' ? 2 : 1;
    this.goToPage(this.currentPage + delta * jump);
  }

  // ─────────────────────────────  실제 렌더  ─────────────────────────────

  async _pageProxy(n) {
    this._proxies ??= new Map();
    if (!this._proxies.has(n)) this._proxies.set(n, await this.pdf.getPage(n));
    return this._proxies.get(n);
  }

  /** 화면에 보이는 페이지만 그리고, 멀어지면 캔버스를 비워 메모리를 돌려준다 */
  _observeVisible() {
    this._io?.disconnect();
    this._io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const n = Number(e.target.dataset.page);
          if (e.isIntersecting) this._renderPage(n);
          else this._releasePage(n);
        }
      },
      { root: this.stage, rootMargin: '300px 0px' },
    );
    for (const p of this.pages.values()) this._io.observe(p.wrap);
  }

  async _renderPage(n) {
    const entry = this.pages.get(n);
    if (!entry || entry.rendered || this._renderQueue.has(n) || this._destroyed) return;
    this._renderQueue.add(n);

    try {
      const page = await this._pageProxy(n);
      const { viewport } = entry;
      // 고해상도 화면에서 흐려지지 않도록 DPR 배수로 그린다 (과하면 메모리를 먹으니 상한 2)
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      entry.canvas.width = Math.floor(viewport.width * dpr);
      entry.canvas.height = Math.floor(viewport.height * dpr);

      entry.task?.cancel();
      entry.task = page.render({
        canvasContext: entry.canvas.getContext('2d', { alpha: false }),
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      });
      await entry.task.promise;
      entry.rendered = true;

      if (!entry.textDone) await this._renderTextLayer(n, page, viewport);
      this.onRendered?.(n, entry);
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn(`${n}쪽 렌더 실패`, e);
    } finally {
      this._renderQueue.delete(n);
    }
  }

  async _renderTextLayer(n, page, viewport) {
    const entry = this.pages.get(n);
    const container = entry?.wrap.querySelector('.textLayer');
    if (!container) return;

    container.replaceChildren();
    setLayerDimensions(container, viewport);

    const layer = new TextLayer({
      textContentSource: page.streamTextContent({ includeMarkedContent: false }),
      container,
      viewport,
    });
    await layer.render();
    entry.textDone = true;
    entry.textDivs = layer.textDivs;
    container.classList.toggle('is-hidden', !this.showText);
  }

  _releasePage(n) {
    const entry = this.pages.get(n);
    // 현재 보고 있는 페이지 주변은 남겨 둔다 (스크롤이 튀는 걸 막기 위해)
    if (!entry || !entry.rendered || Math.abs(n - this.currentPage) < 3) return;
    entry.task?.cancel();
    entry.canvas.width = entry.canvas.height = 0;
    entry.rendered = false;
  }

  // ─────────────────────────────  좌표 변환  ─────────────────────────────

  /** 화면 좌표(clientX/Y) → PDF 좌표. 페이지 밖이면 null */
  toPdfPoint(pageNo, clientX, clientY) {
    const entry = this.pages.get(pageNo);
    if (!entry) return null;
    const rect = entry.canvas.getBoundingClientRect();
    const [x, y] = entry.viewport.convertToPdfPoint(clientX - rect.left, clientY - rect.top);
    return { x, y };
  }

  /** 화면 좌표가 어느 페이지 위인지 */
  pageAt(clientX, clientY) {
    for (const [n, entry] of this.pages) {
      const r = entry.canvas.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return n;
    }
    return null;
  }

  /** PDF 사각형 {x,y,w,h}(좌하단 원점) → 오버레이 레이어 안의 CSS 위치 */
  toLayerRect(pageNo, { x, y, w, h }) {
    const entry = this.pages.get(pageNo);
    if (!entry) return null;
    const vp = entry.viewport;
    // 회전이 걸려 있어도 맞도록 네 꼭짓점을 모두 변환해 감싸는 상자를 구한다
    const corners = [
      vp.convertToViewportPoint(x, y),
      vp.convertToViewportPoint(x + w, y),
      vp.convertToViewportPoint(x, y + h),
      vp.convertToViewportPoint(x + w, y + h),
    ];
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
  }

  /** 화면 길이(px) → PDF 길이(pt). 글자 크기 환산에 쓴다 */
  pxToPt(px) {
    return px / this.scale;
  }
  ptToPx(pt) {
    return pt * this.scale;
  }

  pageSize(pageNo) {
    const entry = this.pages.get(pageNo);
    if (!entry) return { width: 0, height: 0 };
    const [x0, y0, x1, y1] = entry.viewport.viewBox;
    return { width: x1 - x0, height: y1 - y0, x0, y0 };
  }

  layerOf(pageNo) {
    return this.pages.get(pageNo)?.wrap.querySelector('.annotLayer') ?? null;
  }

  // ─────────────────────────────  썸네일 좌표  ─────────────────────────────

  thumbLayerOf(pageNo) {
    return this.thumbsEl?.querySelector(`[data-thumb="${pageNo}"] .thumb__overlay`) ?? null;
  }

  /** 썸네일의 pt → px 배율 */
  thumbScaleOf(pageNo) {
    return this.thumbViewports.get(pageNo)?.scale ?? 0;
  }

  /** PDF 사각형 → 썸네일 안의 CSS 위치 (toLayerRect 의 썸네일판) */
  toThumbRect(pageNo, { x, y, w, h }) {
    const vp = this.thumbViewports.get(pageNo);
    if (!vp) return null;
    const corners = [
      vp.convertToViewportPoint(x, y),
      vp.convertToViewportPoint(x + w, y),
      vp.convertToViewportPoint(x, y + h),
      vp.convertToViewportPoint(x + w, y + h),
    ];
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
  }

  // ─────────────────────────────  스크롤 / 제스처  ─────────────────────────────

  _wireScroll() {
    let ticking = false;
    this.stage.addEventListener('scroll', () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        // 한 장씩 보기에서는 스크롤이 쪽을 바꾸지 않는다 (goToPage 가 정한다)
        if (this.layoutMode === 'single') return this._renderVisibleNow();

        const mid = this.stage.scrollTop + this.stage.clientHeight / 3;
        let best = 1;
        for (const [n, p] of this.pages) {
          if (p.wrap.offsetTop <= mid) best = n;
          else break;
        }
        if (best !== this.currentPage) {
          this.currentPage = best;
          this.onPageChange?.(best);
          this._highlightThumb(best);
        }
        this._renderVisibleNow();
      });
    }, { passive: true });

    // Ctrl(⌘) + 휠 = 확대/축소
    this.stage.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });
  }

  /** iPad/iPhone 두 손가락 확대 */
  _wirePinch() {
    let startDist = 0;
    let startScale = 1;

    this.stage.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 2) return;
      startDist = touchDist(e.touches);
      startScale = this.scale;
    }, { passive: true });

    this.stage.addEventListener('touchmove', (e) => {
      if (e.touches.length !== 2 || !startDist) return;
      e.preventDefault();
      const ratio = touchDist(e.touches) / startDist;
      if (Math.abs(ratio - 1) < 0.04) return; // 손 떨림 무시
      this._pinchPending ??= 0;
      clearTimeout(this._pinchTimer);
      this._pinchPending = clamp(startScale * ratio, ZOOM_MIN, ZOOM_MAX);
      // 손가락을 움직이는 동안은 CSS로만 미리 키우고, 손을 떼면 제대로 다시 그린다
      this._pinchTimer = setTimeout(() => this.setZoom(this._pinchPending), 90);
    }, { passive: false });

    this.stage.addEventListener('touchend', () => { startDist = 0; }, { passive: true });
  }

  // ─────────────────────────────  썸네일  ─────────────────────────────

  async _renderThumbs() {
    if (!this.thumbsEl) return;
    this.thumbsEl.replaceChildren();
    this.thumbViewports.clear(); // 쪽수나 각도가 달라졌을 수 있다

    for (let n = 1; n <= this.pageCount; n++) {
      // 고르기·끌어놓기 같은 조작은 PagePanel 이 맡는다. 여기서는 그리기만 한다.
      const div = document.createElement('div');
      div.className = 'thumb';
      div.dataset.thumb = n;
      // 넣은 표시는 annotLayer 처럼 캔버스 위에 덧그린다 (editor 가 채운다)
      div.innerHTML = `<canvas></canvas><div class="thumb__overlay"></div><span class="thumb__no">${n}</span>`;
      this.thumbsEl.appendChild(div);
    }
    this._highlightThumb(this.currentPage);

    // 썸네일은 한 장씩 천천히 그려 본문 렌더를 방해하지 않게 한다
    for (let n = 1; n <= this.pageCount; n++) {
      if (this._destroyed) return;
      try {
        const page = await this._pageProxy(n);
        const angle = this._angleOf(page); // 본문과 같은 각도로 (아래 _angleOf 주석 참고)
        const vp = page.getViewport({ scale: 1, rotation: angle });
        const scale = 132 / vp.width;
        const thumbVp = page.getViewport({ scale, rotation: angle });
        const canvas = this.thumbsEl.querySelector(`[data-thumb="${n}"] canvas`);
        if (!canvas) continue;
        canvas.width = Math.floor(thumbVp.width);
        canvas.height = Math.floor(thumbVp.height);
        // 표시를 겹쳐 그리려면 썸네일의 좌표계를 알아야 한다
        this.thumbViewports.set(n, thumbVp);
        await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: thumbVp }).promise;
        this.onThumbRendered?.(n);
      } catch { /* 썸네일 실패는 무시 */ }
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  _highlightThumb(n) {
    if (!this.thumbsEl) return;
    for (const t of this.thumbsEl.children) t.classList.toggle('is-current', Number(t.dataset.thumb) === n);
    this.thumbsEl.querySelector('.is-current')?.scrollIntoView({ block: 'nearest' });
  }

  // ─────────────────────────────  검색  ─────────────────────────────

  /** 아주 단순한 전문 검색 — 일치하는 페이지 번호와 앞뒤 문맥을 돌려준다 */
  async search(term) {
    if (!term?.trim() || !this.pdf) return [];
    const needle = term.trim().toLowerCase();
    const hits = [];
    for (let n = 1; n <= this.pageCount; n++) {
      const page = await this._pageProxy(n);
      const text = (await page.getTextContent()).items.map((i) => i.str).join('');
      let idx = text.toLowerCase().indexOf(needle);
      while (idx !== -1 && hits.length < 200) {
        hits.push({ page: n, snippet: text.slice(Math.max(0, idx - 24), idx + needle.length + 24).trim() });
        idx = text.toLowerCase().indexOf(needle, idx + needle.length);
      }
    }
    return hits;
  }

  /** 페이지의 텍스트 조각들 (원본 텍스트 수정 기능이 쓴다) */
  async textItems(pageNo) {
    const page = await this._pageProxy(pageNo);
    const content = await page.getTextContent();
    return content.items
      .filter((it) => it.str?.trim())
      .map((it) => {
        // transform = [a,b,c,d,e,f] — e,f 가 글자 기준선의 시작점
        const [a, b, , d, e, f] = it.transform;
        const size = Math.hypot(b, d) || Math.abs(d) || 10;
        return {
          str: it.str,
          x: e,
          y: f,
          width: it.width,
          height: it.height || size,
          size,
          fontName: it.fontName,
          rotated: Math.abs(a) < 0.01 && Math.abs(b) > 0.01,
        };
      });
  }
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const touchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
