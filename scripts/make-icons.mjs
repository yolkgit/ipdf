/**
 * PWA 아이콘 생성.  node scripts/make-icons.mjs
 *
 * 이미지 라이브러리를 새로 들이는 대신 zlib 만으로 PNG를 직접 써낸다.
 * (아이콘 하나 만들자고 의존성을 늘리는 건 과하다)
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public', 'icons');
mkdirSync(OUT, { recursive: true });

const NAVY = [30, 58, 95];
const PAPER = [255, 255, 255];
const INK = [200, 205, 215];
const STAMP = [192, 39, 28];

// 글자 높이를 1 로 봤을 때의 글자 폭과 사이 간격
const GLYPH_W = 0.72;
const GLYPH_GAP = 0.17;
const pdfTextWidth = (h) => h * (GLYPH_W * 3 + GLYPH_GAP * 2);

class Bitmap {
  constructor(size) {
    this.size = size;
    this.data = new Uint8Array(size * size * 4);
  }

  set(x, y, [r, g, b], alpha = 1) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size || alpha <= 0) return;
    const i = (y * this.size + x) * 4;
    const a = Math.min(1, alpha);
    // 기존 픽셀 위에 알파 합성 (테두리를 부드럽게 하려고)
    this.data[i] = this.data[i] * (1 - a) + r * a;
    this.data[i + 1] = this.data[i + 1] * (1 - a) + g * a;
    this.data[i + 2] = this.data[i + 2] * (1 - a) + b * a;
    this.data[i + 3] = Math.max(this.data[i + 3], Math.round(255 * a));
  }

  roundRect(x, y, w, h, radius, color) {
    for (let py = Math.floor(y); py < y + h; py++) {
      for (let px = Math.floor(x); px < x + w; px++) {
        // 모서리 안쪽인지 판정 — 반지름 밖이면 거리로 부드럽게 자른다
        const dx = Math.max(x + radius - px, px - (x + w - radius - 1), 0);
        const dy = Math.max(y + radius - py, py - (y + h - radius - 1), 0);
        const dist = Math.hypot(dx, dy);
        this.set(px, py, color, dist <= radius ? 1 : Math.max(0, 1 - (dist - radius)));
      }
    }
  }

  circle(cx, cy, r, color, { thickness = 0 } = {}) {
    for (let py = Math.floor(cy - r - 2); py <= cy + r + 2; py++) {
      for (let px = Math.floor(cx - r - 2); px <= cx + r + 2; px++) {
        const d = Math.hypot(px - cx + 0.5, py - cy + 0.5);
        const alpha = thickness
          ? (d <= r && d >= r - thickness ? 1 : 0) // 테두리만
          : Math.max(0, Math.min(1, r - d + 0.5)); // 채우기
        this.set(px, py, color, alpha);
      }
    }
  }

  /** 삼각형 채우기 (문서 아이콘의 접힌 모서리에 쓴다) */
  triangle([x1, y1], [x2, y2], [x3, y3], color) {
    const minX = Math.floor(Math.min(x1, x2, x3));
    const maxX = Math.ceil(Math.max(x1, x2, x3));
    const minY = Math.floor(Math.min(y1, y2, y3));
    const maxY = Math.ceil(Math.max(y1, y2, y3));
    // 어느 변을 기준으로도 같은 쪽에 있으면 삼각형 안쪽이다
    const side = (ax, ay, bx, by, px, py) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const cy = py + 0.5;
        const d1 = side(x1, y1, x2, y2, cx, cy);
        const d2 = side(x2, y2, x3, y3, cx, cy);
        const d3 = side(x3, y3, x1, y1, cx, cy);
        const neg = d1 < 0 || d2 < 0 || d3 < 0;
        const pos = d1 > 0 || d2 > 0 || d3 > 0;
        if (!(neg && pos)) this.set(px, py, color, 1);
      }
    }
  }

  /**
   * 'P' 'D' 'F' 세 글자를 사각형만으로 그린다.
   *
   * 아이콘 하나 만들자고 폰트 파일이나 글자 렌더러를 들이지는 않는다.
   * ⚠ P·D 의 뚫린 구멍은 지우는 게 아니라 배경색으로 덮어 표현한다.
   *   따라서 반드시 단색 배경(딱지) 위에서만 써야 한다.
   */
  glyph(ch, x, y, w, h, color, hole) {
    const stem = w * 0.24; // 세로 기둥 굵기
    const bar = h * 0.16; // 가로 획 굵기

    if (ch === 'P' || ch === 'D') {
      const bh = ch === 'P' ? h * 0.58 : h; // P 는 윗배만, D 는 전체
      const outer = bh * (ch === 'P' ? 0.44 : 0.26);
      const hw = w - stem * 2;
      const hh = bh - bar * 2;
      // ⚠ 속구멍 반지름을 제 크기의 절반까지 키우면 구멍이 슬릿으로 찌그러진다.
      const inner = Math.min(outer - bar, hw * 0.4, hh * 0.4);

      this.roundRect(x, y, w, bh, outer, color);
      this.roundRect(x + stem, y + bar, hw, hh, Math.max(0, inner), hole);
    } else if (ch === 'F') {
      this.roundRect(x, y, w, bar, 0, color); // 윗줄
      this.roundRect(x, y + (h - bar) * 0.46, w * 0.78, bar, 0, color); // 가운뎃줄
    }

    // 세로 기둥을 마지막에 얹어야 둥근 왼쪽 모서리를 덮어 각이 산다
    this.roundRect(x, y, stem, h, 0, color);
  }

  /** cx 를 가운데로 하는 'PDF' */
  pdfText(cx, y, h, color, hole) {
    const gw = h * GLYPH_W;
    let x = cx - pdfTextWidth(h) / 2;
    for (const ch of 'PDF') {
      this.glyph(ch, x, y, gw, h, color, hole);
      x += gw + h * GLYPH_GAP;
    }
  }

  /** 굵기가 있는 직선 */
  line([x1, y1], [x2, y2], color, thickness = 1) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.ceil(len * 2);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const cx = x1 + (x2 - x1) * t;
      const cy = y1 + (y2 - y1) * t;
      this.circle(cx, cy, thickness / 2, color);
    }
  }

  toPng() {
    const { size, data } = this;
    // 각 줄 앞에 필터 바이트(0 = None)를 붙인다
    const raw = Buffer.alloc(size * (size * 4 + 1));
    for (let y = 0; y < size; y++) {
      raw[y * (size * 4 + 1)] = 0;
      Buffer.from(data.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
    }

    const chunk = (type, body) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(body.length);
      const typed = Buffer.concat([Buffer.from(type, 'ascii'), body]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(typed) >>> 0);
      return Buffer.concat([len, typed, crc]);
    };

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw, { level: 9 })),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

/**
 * 프로그램 아이콘 — 남색 바탕에 문서, 그 아래 붉은 PDF 딱지.
 *
 * 16px 까지 줄어들어도 'PDF' 만은 읽혀야 해서, 잔무늬(본문 줄)는 줄이고
 * 딱지를 최대한 크게 잡았다.
 */
function drawIcon(size, { maskable = false } = {}) {
  const bmp = new Bitmap(size);
  const u = size / 100; // 100 기준 단위

  // 배경 — maskable 은 가장자리가 잘려나갈 수 있어 여백을 더 둔다
  const inset = maskable ? 0 : u * 6;
  bmp.roundRect(inset, inset, size - inset * 2, size - inset * 2, maskable ? 0 : u * 20, NAVY);
  if (maskable) bmp.roundRect(0, 0, size, size, 0, NAVY);

  // 종이
  const pw = u * 50;
  const ph = u * 58;
  const px = (size - pw) / 2;
  const py = (size - ph) / 2 - u * 6;
  bmp.roundRect(px, py, pw, ph, u * 4, PAPER);

  // 본문 줄 — 위쪽에만 몇 줄 (아래는 딱지가 덮는다)
  for (let i = 0; i < 3; i++) {
    const lineW = i === 2 ? pw * 0.42 : pw * 0.66;
    bmp.roundRect(px + u * 7, py + u * 9 + i * u * 9, lineW, u * 3.6, u * 1.8, INK);
  }

  // PDF 딱지
  const th = u * 15; // 글자 높이
  const bw = pdfTextWidth(th) + u * 9;
  const bh = th + u * 9;
  const bx = (size - bw) / 2;
  const by = py + ph - bh * 0.5;
  bmp.roundRect(bx - u * 1.6, by - u * 1.6, bw + u * 3.2, bh + u * 3.2, u * 5, NAVY); // 종이와 분리
  bmp.roundRect(bx, by, bw, bh, u * 4, STAMP);
  bmp.pdfText(size / 2, by + (bh - th) / 2, th, PAPER, STAMP);

  return bmp.toPng();
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return c ^ 0xffffffff;
}

/**
 * PDF 파일용 아이콘 — 탐색기에서 PDF 파일에 붙는다.
 *
 * 프로그램 아이콘(진한 남색 사각형)과 달리 "문서"처럼 보여야 한다.
 * 흰 종이 + 접힌 모서리 + 붉은 PDF 딱지로, 파일이 무엇인지 한눈에 알린다.
 */
function drawFileIcon(size) {
  const bmp = new Bitmap(size);
  const u = size / 100;

  const PAGE = [255, 255, 255];
  const EDGE = [176, 184, 196];
  const FOLD = [222, 228, 236];

  // 종이 — 세로로 조금 긴 A4 비율
  const x = u * 20;
  const y = u * 6;
  const w = u * 60;
  const h = u * 88;
  const cut = u * 20; // 접힌 모서리 크기

  // 테두리를 먼저 깔고 그 위에 흰 종이를 얹어 1px 선을 만든다
  bmp.roundRect(x - u, y - u, w + u * 2, h + u * 2, u * 3, EDGE);
  bmp.roundRect(x, y, w, h, u * 2.5, PAGE);

  // 오른쪽 위를 잘라내고(배경색으로 덮기) 접힌 면을 그린다
  const cx = x + w;
  bmp.triangle([cx - cut, y - u], [cx + u, y - u], [cx + u, y + cut], [0, 0, 0, 0]);
  for (let py = 0; py < size; py++) { // 잘라낸 자리를 완전히 투명하게
    for (let px = 0; px < size; px++) {
      const inTri = (px + 0.5) - (cx - cut) > ((py + 0.5) - (y - u));
      if (inTri && px + 0.5 > cx - cut && py + 0.5 < y + cut) {
        const i = (py * size + px) * 4;
        bmp.data[i + 3] = 0;
      }
    }
  }
  bmp.triangle([cx - cut, y], [cx - cut, y + cut], [cx, y + cut], FOLD);
  bmp.line([cx - cut, y], [cx, y + cut], EDGE, u * 1.4);

  // 본문 줄 몇 개
  for (let i = 0; i < 3; i++) {
    bmp.roundRect(x + u * 9, y + u * 30 + i * u * 9, w - u * 18 - (i === 2 ? u * 14 : 0), u * 3.4, u * 1.7, [205, 212, 222]);
  }

  // PDF 딱지 — 아크로뱃처럼 왼쪽 아래에 살짝 걸치게
  const th = u * 15;
  const bw = pdfTextWidth(th) + u * 8;
  const bh = th + u * 8;
  const bx = x - u * 5;
  const by = y + h - bh - u * 7;
  bmp.roundRect(bx, by, bw, bh, u * 3.5, STAMP);
  bmp.pdfText(bx + bw / 2, by + (bh - th) / 2, th, PAGE, STAMP);

  return bmp.toPng();
}

/**
 * Windows 바로가기용 .ico.
 *
 * Vista 이후의 ICO 는 안에 PNG 를 그대로 담을 수 있어서, 이미 만든 PNG 들을
 * 목록만 붙여 묶으면 된다. 여러 크기를 담아야 작업 표시줄·바탕화면에서
 * 각각 알맞은 것을 골라 쓴다.
 */
function makeIco(sizes, draw = (s) => drawIcon(s, { maskable: false })) {
  const images = sizes.map((s) => ({ size: s, png: draw(s) }));

  const HEADER = 6;
  const ENTRY = 16;
  const dir = Buffer.alloc(HEADER + ENTRY * images.length);
  dir.writeUInt16LE(0, 0); // 예약
  dir.writeUInt16LE(1, 2); // 1 = 아이콘
  dir.writeUInt16LE(images.length, 4);

  let offset = dir.length;
  images.forEach((img, i) => {
    const at = HEADER + ENTRY * i;
    dir.writeUInt8(img.size >= 256 ? 0 : img.size, at); // 0 은 256 을 뜻한다
    dir.writeUInt8(img.size >= 256 ? 0 : img.size, at + 1);
    dir.writeUInt8(0, at + 2); // 색 수 (PNG 라 0)
    dir.writeUInt8(0, at + 3); // 예약
    dir.writeUInt16LE(1, at + 4); // 평면
    dir.writeUInt16LE(32, at + 6); // 비트 수
    dir.writeUInt32LE(img.png.length, at + 8);
    dir.writeUInt32LE(offset, at + 12);
    offset += img.png.length;
  });

  return Buffer.concat([dir, ...images.map((i) => i.png)]);
}

const FILES = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['icon-maskable-512.png', 512, { maskable: true }],
  ['apple-touch-icon.png', 180, { maskable: true }], // iOS는 알아서 둥글게 깎는다
];

for (const [name, size, opts] of FILES) {
  const png = drawIcon(size, opts);
  writeFileSync(path.join(OUT, name), png);
  console.log(`  ${name}  ${size}×${size}  ${(png.length / 1024).toFixed(1)}KB`);
}

const SIZES = [16, 32, 48, 64, 128, 256];

const ico = makeIco(SIZES);
writeFileSync(path.join(OUT, 'app.ico'), ico);
console.log(`  app.ico       6가지 크기  ${(ico.length / 1024).toFixed(1)}KB  (프로그램 · 바로가기용)`);

const fileIco = makeIco(SIZES, drawFileIcon);
writeFileSync(path.join(OUT, 'pdf-file.ico'), fileIco);
console.log(`  pdf-file.ico  6가지 크기  ${(fileIco.length / 1024).toFixed(1)}KB  (PDF 파일용)`);

console.log('아이콘 생성 완료 → public/icons');
