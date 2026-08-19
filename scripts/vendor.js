// node_modules의 브라우저용 자산을 public/vendor 로 복사한다.
// 번들러를 쓰지 않으므로(빌드 단계 없음) 이 스크립트가 그 역할을 대신한다.
// public/vendor 는 .gitignore 대상 — 설치 후 `npm run vendor` 한 번 실행.
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)));
const nm = path.join(root, 'node_modules');
const vendor = path.join(root, 'public', 'vendor');

const COPIES = [
  // pdf.js 본체 + 워커 (min 빌드 사용)
  ['pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.mjs'],
  ['pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.mjs'],
  // CJK PDF 렌더에 필수 — 없으면 한자/일부 한글 PDF가 깨진다
  ['pdfjs-dist/cmaps', 'pdfjs/cmaps'],
  ['pdfjs-dist/standard_fonts', 'pdfjs/standard_fonts'],
  // v6부터 JPEG2000/JBIG2/색보정을 WASM으로 처리
  ['pdfjs-dist/wasm', 'pdfjs/wasm'],
  ['pdfjs-dist/iccs', 'pdfjs/iccs'],
  // 페이지 조작(회전/삭제/병합)을 브라우저에서 수행하기 위해 필요.
  // 텍스트/폰트 렌더링은 서버가 담당하므로 브라우저에 폰트는 넣지 않는다.
  ['pdf-lib/dist/pdf-lib.esm.min.js', 'pdf-lib.esm.js'],
];

await rm(vendor, { recursive: true, force: true });
await mkdir(vendor, { recursive: true });

for (const [from, to] of COPIES) {
  const src = path.join(nm, from);
  const dst = path.join(vendor, to);
  await mkdir(path.dirname(dst), { recursive: true });
  await cp(src, dst, { recursive: true });
  console.log(`  ${to}`);
}

console.log('vendor 자산 복사 완료 → public/vendor');
