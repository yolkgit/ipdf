// node_modules 의 브라우저용 자산을 public/vendor 로 복사한다.
// 번들러를 쓰지 않으므로(빌드 단계 없음) 이 스크립트가 그 역할을 대신한다.
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const nm = path.join(root, 'node_modules');
const vendor = path.join(root, 'public', 'vendor');

const COPIES = [
  // 화면에 PDF를 그리는 쪽
  ['pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.mjs'],
  ['pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.mjs'],
  ['pdfjs-dist/cmaps', 'pdfjs/cmaps'], // 한자/CJK PDF 렌더에 필수
  ['pdfjs-dist/standard_fonts', 'pdfjs/standard_fonts'],
  ['pdfjs-dist/wasm', 'pdfjs/wasm'], // JPEG2000·JBIG2 디코딩
  ['pdfjs-dist/iccs', 'pdfjs/iccs'], // 색 보정

  // PDF를 다시 써내는 쪽
  ['pdf-lib/dist/pdf-lib.esm.min.js', 'pdf-lib.esm.js'],
  // 한글 폰트 임베드에 필요. ESM 빌드는 pako 를 외부 의존으로 남겨 두는데 pako 1.x 에는
  // ESM 빌드가 없어 번들러 없이는 못 쓴다. UMD 빌드는 pako 를 품고 있어 그대로 쓸 수 있다.
  ['@pdf-lib/fontkit/dist/fontkit.umd.min.js', 'fontkit.umd.js'],

  // 한글 폰트를 쓴 글자만 잘라내는 서브셋터.
  // pdf-lib 자체 서브셋(subset:true)은 CJK 글리프를 깨뜨려서 못 쓴다.
  ['harfbuzzjs/hb-subset.wasm', 'hb-subset.wasm'],
];

await rm(vendor, { recursive: true, force: true });
await mkdir(vendor, { recursive: true });

for (const [from, to] of COPIES) {
  const dst = path.join(vendor, to);
  await mkdir(path.dirname(dst), { recursive: true });
  await cp(path.join(nm, from), dst, { recursive: true });
  console.log(`  ${to}`);
}

console.log('vendor 자산 복사 완료 → public/vendor');
