/**
 * 손글씨 서명 패드.
 * Pointer Events 로 마우스·손가락·Apple Pencil을 한 번에 다룬다.
 * pointerType === 'pen' 이면 필압(pressure)을 굵기에 반영한다.
 */
import { trimCanvas } from '../ui.js';

// ─────────────────────────────  내 서명 / 도장 보관  ─────────────────────────────
//
// 이 PC의 브라우저에만 저장한다. 서버로 올라가지 않는다.

const KEY = { sign: 'dhpdf.sign', stamp: 'dhpdf.stamp' };

/** @param kind 'sign' | 'stamp' */
export function getMyStamp(kind) {
  try {
    return localStorage.getItem(KEY[kind]) || null;
  } catch {
    return null; // 시크릿 모드 등에서 접근이 막힌 경우
  }
}

export function setMyStamp(kind, dataUrl) {
  try {
    dataUrl ? localStorage.setItem(KEY[kind], dataUrl) : localStorage.removeItem(KEY[kind]);
    return true;
  } catch {
    return false;
  }
}

export class SignPad {
  constructor(canvas, { color = '#0d1a99', width = 2.4, background = null } = {}) {
    this.canvas = canvas;
    this.color = color;
    this.baseWidth = width;
    this.background = background;
    this.empty = true;

    this._resize();
    this._wire();
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(canvas);
  }

  destroy() {
    this._ro?.disconnect();
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width) return;

    // 이미 그린 내용을 잃지 않도록 옮겨 담는다
    const prev = this.empty ? null : cloneCanvas(this.canvas);

    this.canvas.width = Math.floor(rect.width * dpr);
    this.canvas.height = Math.floor(rect.height * dpr);
    const ctx = this.canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.lineCap = ctx.lineJoin = 'round';
    this.ctx = ctx;
    this.cssSize = { width: rect.width, height: rect.height };

    if (this.background) {
      ctx.fillStyle = this.background;
      ctx.fillRect(0, 0, rect.width, rect.height);
    }
    if (prev) ctx.drawImage(prev, 0, 0, rect.width, rect.height);
  }

  _wire() {
    let drawing = false;
    let last = null;

    const pos = (e) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const strokeWidth = (e) => {
      // 필압이 없는 기기는 pressure가 0.5로 고정돼 온다
      if (e.pointerType !== 'pen' || !e.pressure || e.pressure === 0.5) return this.baseWidth;
      return this.baseWidth * (0.35 + e.pressure * 1.3);
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      drawing = true;
      last = pos(e);
      this.empty = false;

      // 점 하나만 찍어도 보이게
      this.ctx.beginPath();
      this.ctx.fillStyle = this.color;
      this.ctx.arc(last.x, last.y, strokeWidth(e) / 2, 0, Math.PI * 2);
      this.ctx.fill();
      this.onChange?.();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      e.preventDefault();
      for (const p of e.getCoalescedEvents?.() ?? [e]) {
        const now = pos(p);
        this.ctx.strokeStyle = this.color;
        this.ctx.lineWidth = strokeWidth(p);
        this.ctx.beginPath();
        this.ctx.moveTo(last.x, last.y);
        this.ctx.lineTo(now.x, now.y);
        this.ctx.stroke();
        last = now;
      }
    });

    const end = (e) => {
      if (!drawing) return;
      drawing = false;
      this.canvas.releasePointerCapture?.(e.pointerId);
      this.onChange?.();
    };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
    this.canvas.addEventListener('pointerleave', end);
  }

  clear() {
    const { width, height } = this.cssSize ?? { width: 0, height: 0 };
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.background) {
      this.ctx.fillStyle = this.background;
      this.ctx.fillRect(0, 0, width, height);
    }
    this.empty = true;
    this.onChange?.();
  }

  /** 여백을 잘라낸 투명 배경 PNG data:URL. 아무것도 안 그렸으면 null */
  toDataUrl() {
    if (this.empty) return null;
    const trimmed = trimCanvas(this.canvas, 10);
    return (trimmed ?? this.canvas).toDataURL('image/png');
  }
}

function cloneCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

/**
 * 이름으로 간단한 원형 도장 이미지를 만든다.
 * 실제 인감을 스캔해 올리는 게 원칙이지만, 당장 도장 파일이 없어도 결재를 돌릴 수 있게 한다.
 */
export function makeNameStamp(name, { color = '#c0271c', size = 240 } = {}) {
  const chars = [...String(name || '').trim()].slice(-3); // 성을 뺀 이름 위주로 최대 3자
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;

  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.055;
  ctx.beginPath();
  ctx.arc(c, c, c - ctx.lineWidth, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (chars.length <= 1) {
    ctx.font = `700 ${size * 0.52}px 'Malgun Gothic','Apple SD Gothic Neo',sans-serif`;
    ctx.fillText(chars[0] ?? '印', c, c + size * 0.02);
  } else if (chars.length === 2) {
    ctx.font = `700 ${size * 0.4}px 'Malgun Gothic','Apple SD Gothic Neo',sans-serif`;
    ctx.fillText(chars[0], c, c - size * 0.16);
    ctx.fillText(chars[1], c, c + size * 0.18);
  } else {
    // 3자는 전통 도장처럼 오른쪽 위→아래, 왼쪽 순으로 배치
    ctx.font = `700 ${size * 0.32}px 'Malgun Gothic','Apple SD Gothic Neo',sans-serif`;
    ctx.fillText(chars[0], c + size * 0.16, c - size * 0.15);
    ctx.fillText(chars[1], c + size * 0.16, c + size * 0.17);
    ctx.fillText(chars[2], c - size * 0.17, c + size * 0.01);
  }

  return canvas.toDataURL('image/png');
}
