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

/** 문서 + 도장 모양의 아이콘 */
function drawIcon(size, { maskable = false } = {}) {
  const bmp = new Bitmap(size);
  const u = size / 100; // 100 기준 단위

  // 배경 — maskable 은 가장자리가 잘려나갈 수 있어 여백을 더 둔다
  const inset = maskable ? 0 : u * 6;
  bmp.roundRect(inset, inset, size - inset * 2, size - inset * 2, maskable ? 0 : u * 20, NAVY);
  if (maskable) bmp.roundRect(0, 0, size, size, 0, NAVY);

  // 종이
  const pw = u * 40;
  const ph = u * 52;
  const px = (size - pw) / 2 - u * 4;
  const py = (size - ph) / 2 - u * 3;
  bmp.roundRect(px, py, pw, ph, u * 3, PAPER);

  // 본문 줄
  for (let i = 0; i < 5; i++) {
    const lineY = py + u * 10 + i * u * 8;
    const lineW = i === 4 ? pw * 0.45 : pw * 0.68;
    bmp.roundRect(px + u * 6, lineY, lineW, u * 3.4, u * 1.7, INK);
  }

  // 결재 도장
  const cx = px + pw + u * 3;
  const cy = py + ph - u * 8;
  const r = u * 15;
  bmp.circle(cx, cy, r + u * 2.4, PAPER); // 흰 테두리로 종이와 분리
  bmp.circle(cx, cy, r, STAMP, { thickness: u * 3.4 });
  bmp.circle(cx, cy, r * 0.42, STAMP);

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
 * Windows 바로가기용 .ico.
 *
 * Vista 이후의 ICO 는 안에 PNG 를 그대로 담을 수 있어서, 이미 만든 PNG 들을
 * 목록만 붙여 묶으면 된다. 여러 크기를 담아야 작업 표시줄·바탕화면에서
 * 각각 알맞은 것을 골라 쓴다.
 */
function makeIco(sizes) {
  const images = sizes.map((s) => ({ size: s, png: drawIcon(s, { maskable: false }) }));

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

const ico = makeIco([16, 32, 48, 64, 128, 256]);
writeFileSync(path.join(OUT, 'app.ico'), ico);
console.log(`  app.ico  6가지 크기  ${(ico.length / 1024).toFixed(1)}KB  (바탕화면 바로가기용)`);

console.log('아이콘 생성 완료 → public/icons');
