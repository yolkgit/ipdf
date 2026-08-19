/** 화면 조립에 쓰는 작은 도구들. 프레임워크 없이 문자열 템플릿 + 이벤트 위임으로 간다. */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** HTML 이스케이프. 사용자 입력(이름·제목·의견)은 반드시 여기를 거친다. */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** 이미 안전한 HTML 조각을 그대로 끼워 넣을 때 */
export const raw = (s) => ({ __raw: String(s ?? '') });

function render(v) {
  if (v == null || v === false || v === true) return '';
  if (Array.isArray(v)) return v.map(render).join('');
  if (typeof v === 'object' && '__raw' in v) return v.__raw;
  return esc(v);
}

/** 기본이 이스케이프인 템플릿 리터럴 — html`<p>${사용자입력}</p>` */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return out;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

// ─────────────────────────────  알림  ─────────────────────────────

export function toast(message, kind = '') {
  const box = $('[data-toasts]');
  const node = el('div', { class: `toast ${kind ? `toast--${kind}` : ''}` }, message);
  box.appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity .25s';
    node.style.opacity = '0';
    setTimeout(() => node.remove(), 260);
  }, kind === 'err' ? 5200 : 2800);
}

export const toastError = (e) => toast(e?.message || '알 수 없는 오류가 발생했습니다.', 'err');

// ─────────────────────────────  모달  ─────────────────────────────

/**
 * 모달을 띄우고 결과를 기다린다.
 * body 안의 [data-close="값"] 버튼을 누르면 그 값으로 닫힌다.
 * onMount(bodyEl, close) 로 내부 동작을 붙일 수 있다.
 */
export function modal({ title, body, footer, onMount, width }) {
  const dlg = $('[data-modal]');
  dlg.innerHTML = html`
    <form method="dialog" class="modal__form">
      <div class="modal__head">${title}</div>
      <div class="modal__body">${raw(body ?? '')}</div>
      <div class="modal__foot">${raw(footer ?? '<button class="btn" value="cancel">닫기</button>')}</div>
    </form>`;
  if (width) dlg.style.maxWidth = `min(${width}px, 94vw)`;

  return new Promise((resolve) => {
    let settled = false;
    const close = (value) => {
      if (settled) return;
      settled = true;
      dlg.returnValue = typeof value === 'string' ? value : '';
      dlg.close();
      resolve(value);
    };

    dlg.addEventListener('close', () => { if (!settled) { settled = true; resolve(dlg.returnValue || null); } }, { once: true });
    dlg.querySelectorAll('[data-close]').forEach((b) =>
      b.addEventListener('click', (e) => { e.preventDefault(); close(b.dataset.close); }));

    dlg.showModal();
    onMount?.($('.modal__body', dlg), close, dlg);
  });
}

export async function confirmDialog(message, { okText = '확인', danger = false, title = '확인' } = {}) {
  const result = await modal({
    title,
    body: html`<p style="margin:0;white-space:pre-wrap">${message}</p>`,
    footer: `<button class="btn" data-close="cancel">취소</button>
             <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-close="ok">${esc(okText)}</button>`,
  });
  return result === 'ok';
}

export async function promptDialog(message, { placeholder = '', okText = '확인', required = true, multiline = true, title = '입력' } = {}) {
  let value = null;
  await modal({
    title,
    body: html`
      <p style="margin:0 0 10px">${message}</p>
      ${raw(multiline
        ? `<textarea class="input" data-field rows="4" placeholder="${esc(placeholder)}"></textarea>`
        : `<input class="input" data-field placeholder="${esc(placeholder)}">`)}
      <p class="hint" data-err style="color:var(--danger);min-height:18px;margin:6px 0 0"></p>`,
    footer: `<button class="btn" data-close="cancel">취소</button>
             <button class="btn btn--primary" data-ok>${esc(okText)}</button>`,
    onMount(body, close, dlg) {
      const field = $('[data-field]', body);
      field.focus();
      $('[data-ok]', dlg).addEventListener('click', (e) => {
        e.preventDefault();
        if (required && !field.value.trim()) {
          $('[data-err]', body).textContent = '내용을 입력해 주세요.';
          field.focus();
          return;
        }
        value = field.value.trim();
        close('ok');
      });
    },
  });
  return value;
}

// ─────────────────────────────  표시 헬퍼  ─────────────────────────────

/** '2026-08-18 14:03:11' → '8/18 14:03' (오늘이면 시각만) */
export function fmtDate(s, { withTime = true } = {}) {
  if (!s) return '';
  const [date, time = ''] = String(s).split(' ');
  const [y, m, d] = date.split('-');
  const today = new Date().toISOString().slice(0, 10);
  if (date === today) return withTime ? time.slice(0, 5) : '오늘';
  const thisYear = String(new Date().getFullYear());
  const head = y === thisYear ? `${+m}/${+d}` : `${y.slice(2)}.${+m}.${+d}`;
  return withTime && time ? `${head} ${time.slice(0, 5)}` : head;
}

export const fmtSize = (n) =>
  n < 1024 ? `${n}B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`;

/** '이팀장 팀장' 처럼 이름+직급 */
export const personLabel = (name, rank) => (rank ? `${name} ${rank}` : name || '');

export function spinner(text = '불러오는 중…') {
  return html`<div class="empty"><span class="spinner-inline"></span><p>${text}</p></div>`;
}

export function emptyState(icon, title, desc = '') {
  return html`<div class="empty">
    <div class="empty__icon">${icon}</div>
    <p style="font-weight:600;color:var(--text-2)">${title}</p>
    ${desc ? raw(html`<p>${desc}</p>`) : ''}
  </div>`;
}

/** 이미지 파일을 data:URL 로 (서명·도장 업로드용) */
export const fileToDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('이미지를 읽지 못했습니다.'));
    r.readAsDataURL(file);
  });

/** PNG 캔버스에서 실제로 그려진 영역만 잘라낸다 (서명 여백 제거) */
export function trimCanvas(canvas, padding = 6) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const { data } = ctx.getImageData(0, 0, width, height);

  let top = height, left = width, right = 0, bottom = 0, found = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        found = true;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  if (!found) return null;

  const w = right - left + 1 + padding * 2;
  const h = bottom - top + 1 + padding * 2;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').drawImage(canvas, left - padding, top - padding, w, h, 0, 0, w, h);
  return out;
}
