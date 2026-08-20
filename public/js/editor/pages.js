/**
 * 페이지 조작 — 회전 / 삭제 / 순서 변경 / 분할 / 병합 / 이미지→PDF.
 *
 * 여기는 브라우저에서 pdf-lib 로 처리한다. 기안자가 자기 문서를 편집하는 단계라
 * 서버가 그대로 새 원본으로 받아도 신뢰 문제가 없다.
 * (결재가 끝난 최종본만큼은 반드시 서버가 만든다)
 *
 * 각 함수는 { bytes, pageMap } 을 돌려준다.
 * pageMap[예전페이지번호] = 새 페이지번호(1-based) 또는 null(삭제됨).
 * 호출자는 이걸로 기존 주석의 page 값을 옮겨 주면 표시가 살아남는다.
 */
import { PDFDocument, degrees } from 'pdf-lib';

const load = (bytes) => PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });

const identityMap = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, i + 1]));

/**
 * 페이지 회전.
 * PDF의 /Rotate 만 바꾸므로 사용자 공간 좌표는 그대로다 → 주석이 따라 돌아간다.
 */
export async function rotatePages(bytes, pageNos, delta = 90) {
  const pdf = await load(bytes);
  for (const n of pageNos) {
    const page = pdf.getPage(n - 1);
    if (!page) continue;
    page.setRotation(degrees((page.getRotation().angle + delta + 360) % 360));
  }
  return { bytes: await pdf.save(), pageMap: identityMap(pdf.getPageCount()) };
}

export async function deletePages(bytes, pageNos) {
  const pdf = await load(bytes);
  const total = pdf.getPageCount();
  const doomed = new Set(pageNos);

  if (doomed.size >= total) throw new Error('모든 페이지를 지울 수는 없습니다.');

  // 뒤에서부터 지워야 인덱스가 밀리지 않는다
  for (const n of [...doomed].sort((a, b) => b - a)) pdf.removePage(n - 1);

  const pageMap = {};
  let next = 1;
  for (let n = 1; n <= total; n++) pageMap[n] = doomed.has(n) ? null : next++;

  return { bytes: await pdf.save(), pageMap };
}

/**
 * 페이지를 원하는 순서로 다시 늘어놓는다.
 * order 는 "새 문서에 들어갈 원본 페이지 번호"를 순서대로 적은 배열이다.
 *   [3,1,2]   → 3쪽을 맨 앞으로
 *   [1,1,2,3] → 1쪽을 복제
 * 같은 번호가 여러 번 나오면 복제된다. 이때 주석은 첫 번째 것만 따라간다.
 */
export async function reorderPages(bytes, order) {
  const src = await load(bytes);
  const total = src.getPageCount();
  const wanted = order.filter((n) => Number.isInteger(n) && n >= 1 && n <= total);
  if (!wanted.length) throw new Error('남길 페이지가 없습니다.');

  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, wanted.map((n) => n - 1));
  copied.forEach((p) => out.addPage(p));

  const pageMap = {};
  for (let n = 1; n <= total; n++) pageMap[n] = null; // 빠진 페이지는 null
  wanted.forEach((oldNo, idx) => {
    if (pageMap[oldNo] == null) pageMap[oldNo] = idx + 1; // 복제 시 첫 번째 자리로
  });

  return { bytes: await out.save(), pageMap };
}

/** 페이지를 from 위치에서 to 위치로 옮긴다 (둘 다 1-based) */
export async function movePage(bytes, from, to) {
  const total = (await load(bytes)).getPageCount();
  if (from === to || from < 1 || to < 1 || from > total || to > total) {
    return { bytes, pageMap: identityMap(total) };
  }
  const order = Array.from({ length: total }, (_, i) => i + 1);
  order.splice(to - 1, 0, ...order.splice(from - 1, 1));
  return reorderPages(bytes, order);
}

/** 고른 페이지를 바로 뒤에 복제한다 */
export async function duplicatePages(bytes, pageNos) {
  const total = (await load(bytes)).getPageCount();
  const dup = new Set(pageNos);
  const order = [];
  for (let n = 1; n <= total; n++) {
    order.push(n);
    if (dup.has(n)) order.push(n);
  }
  return reorderPages(bytes, order);
}

/** 고른 페이지 뒤(또는 맨 앞)에 빈 페이지를 끼운다 */
export async function insertBlankPage(bytes, afterPageNo) {
  const src = await load(bytes);
  const total = src.getPageCount();
  const ref = src.getPage(Math.min(Math.max(afterPageNo, 1), total) - 1);
  const { width, height } = ref.getSize(); // 옆 페이지와 같은 크기로

  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, src.getPageIndices());

  const pageMap = {};
  copied.forEach((p, i) => {
    out.addPage(p);
    pageMap[i + 1] = out.getPageCount();
    if (i + 1 === afterPageNo) out.addPage([width, height]);
  });

  return { bytes: await out.save(), pageMap };
}

/** 다른 PDF를 뒤에 붙인다. 기존 페이지 번호는 그대로라 주석도 그대로. */
export async function mergePdf(bytes, otherBytes) {
  const base = await load(bytes);
  const before = base.getPageCount();
  const other = await load(otherBytes);

  const copied = await base.copyPages(other, other.getPageIndices());
  copied.forEach((p) => base.addPage(p));

  return { bytes: await base.save(), pageMap: identityMap(before), added: copied.length };
}

/** 고른 페이지만 뽑아 새 PDF로 (내려받기용 — 원본은 건드리지 않는다) */
export async function extractPages(bytes, pageNos) {
  const src = await load(bytes);
  const wanted = [...new Set(pageNos)].sort((a, b) => a - b).filter((n) => n >= 1 && n <= src.getPageCount());
  if (!wanted.length) throw new Error('뽑을 페이지를 고르세요.');

  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, wanted.map((n) => n - 1));
  copied.forEach((p) => out.addPage(p));
  return out.save();
}

/** 사진/스캔 이미지를 PDF로 (A4에 여백 맞춰 앉힌다) */
export async function pdfFromImages(files) {
  const pdf = await PDFDocument.create();
  const A4 = { w: 595.28, h: 841.89 };
  const margin = 28;

  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isPng = file.type === 'image/png' || (bytes[0] === 0x89 && bytes[1] === 0x50);
    let img;
    try {
      img = isPng ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    } catch {
      throw new Error(`${file.name} 은(는) PNG 또는 JPG가 아니거나 손상되었습니다.`);
    }

    const scale = Math.min((A4.w - margin * 2) / img.width, (A4.h - margin * 2) / img.height, 1);
    const w = img.width * scale;
    const h = img.height * scale;
    const page = pdf.addPage([A4.w, A4.h]);
    page.drawImage(img, { x: (A4.w - w) / 2, y: (A4.h - h) / 2, width: w, height: h });
  }

  if (pdf.getPageCount() === 0) throw new Error('변환할 이미지가 없습니다.');
  return pdf.save();
}

/** pageMap 에 맞춰 주석의 페이지 번호를 옮긴다. 지워진 페이지의 주석은 버린다. */
export function remapAnnotations(items, pageMap) {
  const kept = [];
  let dropped = 0;
  for (const a of items) {
    const next = pageMap[a.page];
    if (next == null) { dropped++; continue; }
    kept.push({ ...a, page: next });
  }
  return { items: kept, dropped };
}
