/**
 * 원본 PDF + 주석 + 결재란을 합성해 최종본을 만든다.
 *
 * 이 작업은 반드시 서버에서만 한다. 브라우저가 만든 PDF를 그대로 받아 저장하면
 * 결재 도장이 찍힌 문서를 클라이언트가 마음대로 조작할 수 있기 때문이다.
 */
import { readFile } from 'node:fs/promises';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import subsetFont from 'subset-font';
import { db } from './db.js';
import { config } from './config.js';
import { FILE_KIND, STEP_STATUS, isProgressKind } from '../shared/constants.mjs';
import { HttpError, originalFileOf, readFileBytes, savePdf } from './storage.js';
import { drawAnnotation, drawLine, safeWidth, sanitizeText } from './pdfdraw.js';

let fontBytesCache = null;
const loadFontBytes = async () => (fontBytesCache ??= await readFile(config.fontPath));

// 문서에 어떤 글자가 있든 항상 들어가야 하는 기본 글자들 (결재란·푸터·숫자·기호)
const BASE_CHARS =
  '결재전대합의참조기안상신반려생략열람' +
  '년월일시분초쪽전자문서위변조검증' +
  '사원주임대리과장차부이장표' +
  '0123456789' +
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
  ' .,:;/·-–—()[]{}<>@#%&*+=_~!?\'"$￦°' +
  '미결리보기';

/**
 * 한글 폰트를 임베드한다.
 *
 * ⚠ pdf-lib 의 `subset: true` 는 쓰면 안 된다.
 * CJK 에서 글리프 외곽선이 깨져 "글자는 복사되는데 화면에는 안 보이는" PDF가 나온다
 * (pdf-lib #1232). 텍스트 추출만으로는 이 문제가 안 잡히므로 반드시 렌더까지 확인해야 한다.
 *
 * 대신 harfbuzz 기반 subset-font 로 먼저 정확히 잘라낸 뒤,
 * pdf-lib 에는 통째로(subset:false) 넘긴다. 26KB 내외로 줄면서 글자도 온전하다.
 */
async function embedKoreanFont(pdfDoc, usedText = '') {
  const full = await loadFontBytes();
  pdfDoc.registerFontkit(fontkit);

  const chars = [...new Set(BASE_CHARS + sanitizeText(usedText))].join('');
  try {
    const subset = await subsetFont(full, chars, { targetFormat: 'truetype' });
    return await pdfDoc.embedFont(subset, { subset: false });
  } catch (e) {
    // 서브셋에 실패하면 파일은 커지지만(5MB) 글자는 온전한 쪽을 택한다
    console.warn('[finalize] 폰트 서브셋 실패 → 전체 임베드로 대체:', e.message);
    return pdfDoc.embedFont(full, { subset: false });
  }
}

/** 이미지 소스를 PDFImage 로 (같은 문서 안에서는 캐시) */
function makeImageEmbedder(pdfDoc) {
  const cache = new Map();

  const bytesFor = (src) => {
    if (!src) return null;
    if (typeof src !== 'string') return null;

    const dataUrl = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(src);
    if (dataUrl) return { kind: dataUrl[1], buf: Buffer.from(dataUrl[2], 'base64') };

    // user:12:stamp — 사용자가 등록해 둔 도장/서명
    const user = /^user:(\d+):(sign|stamp)$/.exec(src);
    if (user) {
      const col = user[2] === 'sign' ? 'sign_image' : 'stamp_image';
      const row = db.prepare(`SELECT ${col} AS img FROM users WHERE id = ?`).get(Number(user[1]));
      return row?.img ? { kind: 'png', buf: row.img } : null;
    }

    // step:34 — 결재 당시 찍힌 도장 사본
    const step = /^step:(\d+)$/.exec(src);
    if (step) {
      const row = db.prepare(`SELECT sign_snapshot AS img FROM approval_steps WHERE id = ?`).get(Number(step[1]));
      return row?.img ? { kind: 'png', buf: row.img } : null;
    }
    return null;
  };

  return async (src) => {
    if (cache.has(src)) return cache.get(src);
    let img = null;
    try {
      const found = bytesFor(src);
      if (found) {
        img = found.kind === 'jpeg'
          ? await pdfDoc.embedJpg(found.buf)
          : await pdfDoc.embedPng(found.buf);
      }
    } catch (e) {
      console.warn('[finalize] 이미지 임베드 실패:', e.message);
    }
    cache.set(src, img);
    return img;
  };
}

// ─────────────────────────────  결재란  ─────────────────────────────

const BOX = { col: 54, head: 15, body: 40, foot: 13, label: 20 };

/**
 * 1페이지 우측 상단에 결재란을 그린다.
 * ┌──┬─────┬─────┐
 * │결│ 팀장│ 부장│  ← 직급
 * │  ├─────┼─────┤
 * │재│ [인]│ [인]│  ← 도장(또는 이름)
 * │  ├─────┼─────┤
 * │  │ 8/18│ 8/19│  ← 처리일
 * └──┴─────┴─────┘
 */
async function drawApprovalBox(page, steps, deps) {
  const cols = steps.filter((s) => isProgressKind(s.kind));
  if (cols.length === 0) return;

  const { font } = deps;
  const totalW = BOX.label + BOX.col * cols.length;
  const totalH = BOX.head + BOX.body + BOX.foot;
  const { width, height } = page.getSize();
  const x0 = Math.max(10, width - totalW - 24);
  const y0 = height - totalH - 24;

  const line = (sx, sy, ex, ey) =>
    page.drawLine({ start: { x: sx, y: sy }, end: { x: ex, y: ey }, thickness: 0.7, color: rgb(0.15, 0.15, 0.15) });

  // 흰 바탕을 먼저 깔아야 본문 위에 겹쳐도 읽을 수 있다
  page.drawRectangle({ x: x0, y: y0, width: totalW, height: totalH, color: rgb(1, 1, 1), opacity: 0.95 });
  page.drawRectangle({
    x: x0, y: y0, width: totalW, height: totalH,
    borderColor: rgb(0.15, 0.15, 0.15), borderWidth: 0.9,
  });

  // 세로줄
  line(x0 + BOX.label, y0, x0 + BOX.label, y0 + totalH);
  for (let i = 1; i < cols.length; i++) {
    const x = x0 + BOX.label + BOX.col * i;
    line(x, y0, x, y0 + totalH);
  }
  // 가로줄 (라벨 칸은 통칸이라 라벨 오른쪽부터 긋는다)
  line(x0 + BOX.label, y0 + BOX.foot, x0 + totalW, y0 + BOX.foot);
  line(x0 + BOX.label, y0 + BOX.foot + BOX.body, x0 + totalW, y0 + BOX.foot + BOX.body);

  // 세로쓰기 "결재"
  const label = ['결', '재'];
  label.forEach((ch, i) => {
    const w = safeWidth(font, ch, 9);
    drawLine(page, ch, x0 + (BOX.label - w) / 2, y0 + totalH / 2 + 4 - i * 11, {
      font, size: 9, color: rgb(0.1, 0.1, 0.1), bold: true,
    });
  });

  for (const [i, step] of cols.entries()) {
    const cx = x0 + BOX.label + BOX.col * i;
    const center = (text, size, y, bold = false, color = rgb(0.1, 0.1, 0.1)) => {
      const t = String(text ?? '');
      if (!t) return;
      drawLine(page, t, cx + (BOX.col - safeWidth(font, t, size)) / 2, y, { font, size, color, bold });
    };

    // 머리: 직급 (전결/대결이면 그 표시가 우선)
    const arbitrated = step.status === STEP_STATUS.ARBITRATED;
    const delegated = step.acted_by && step.acted_by !== step.approver_id;
    const head = arbitrated ? '전결' : delegated ? '대결' : step.approver_rank || '결재';
    center(head, 8, y0 + BOX.foot + BOX.body + 4.5, true, arbitrated || delegated ? rgb(0.75, 0.1, 0.1) : rgb(0.1, 0.1, 0.1));

    // 몸: 도장 이미지, 없으면 이름
    const img = step.has_snapshot ? await deps.embedImage(`step:${step.id}`) : null;
    const acted = step.status === STEP_STATUS.APPROVED || arbitrated;

    if (img && acted) {
      const max = Math.min(BOX.col - 8, BOX.body - 8);
      const scale = Math.min(max / img.width, max / img.height);
      page.drawImage(img, {
        x: cx + (BOX.col - img.width * scale) / 2,
        y: y0 + BOX.foot + (BOX.body - img.height * scale) / 2,
        width: img.width * scale,
        height: img.height * scale,
      });
    } else if (acted) {
      center(step.acted_by_name || step.approver_name, 10, y0 + BOX.foot + BOX.body / 2 - 3);
    } else if (step.status === STEP_STATUS.REJECTED) {
      center('반려', 11, y0 + BOX.foot + BOX.body / 2 - 4, true, rgb(0.8, 0.1, 0.1));
    }

    // 이름은 항상 작게 아래에 (도장만 있으면 누구 것인지 모른다)
    center(step.approver_name, 6.5, y0 + BOX.foot + 2.5, false, rgb(0.35, 0.35, 0.35));

    // 발: 처리일
    center(step.acted_at ? step.acted_at.slice(5, 10).replace('-', '.') : '', 7, y0 + 4, false, rgb(0.3, 0.3, 0.3));
  }
}

/** 모든 페이지 아래에 문서번호·쪽번호·검증 안내 */
function drawFooter(page, { docNo, pageNo, pageCount, font }) {
  const verify = config.publicBaseUrl ? ` · 위변조 검증 ${config.publicBaseUrl}/verify` : '';
  const text = `${docNo} · ${pageNo}/${pageCount} · 전자결재 문서${verify}`;
  drawLine(page, text, 22, 12, { font, size: 6.5, color: rgb(0.45, 0.45, 0.45) });
}

/**
 * 미리보기에는 대각선 워터마크를 넣는다.
 * 이게 없으면 미리보기 PDF를 확정본으로 착각해 결재 없이 돌려쓸 수 있다.
 */
function drawDraftWatermark(page, font) {
  const { width, height } = page.getSize();
  const text = '미결재 · 미리보기';
  const size = Math.min(width, height) / 12;
  const textWidth = safeWidth(font, text, size);
  const angle = 40;
  const rad = (angle * Math.PI) / 180;

  // 회전 기준점이 텍스트 좌하단이므로, 회전 후 중앙에 오도록 시작점을 역산한다
  page.drawText(text, {
    x: width / 2 - (textWidth / 2) * Math.cos(rad),
    y: height / 2 - (textWidth / 2) * Math.sin(rad),
    size,
    font,
    color: rgb(0.87, 0.89, 0.93),
    rotate: degrees(angle),
  });
}

// ─────────────────────────────  합성  ─────────────────────────────

/**
 * 문서의 현재 상태를 반영한 PDF 바이트를 만든다.
 * @param docId
 * @param opts.includeApprovalBox  결재란을 그릴지
 * @param opts.draft               미리보기 워터마크를 넣을지
 */
export async function buildFlattenedPdf(docId, { includeApprovalBox = true, draft = false } = {}) {
  const doc = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(docId);
  if (!doc) throw new HttpError(404, '문서를 찾을 수 없습니다.');

  const source = originalFileOf(docId);
  if (!source) throw new HttpError(400, '원본 PDF가 없습니다.');

  const pdfDoc = await PDFDocument.load(await readFileBytes(source), {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  // 주석: z 순서대로 그려야 겹침이 화면과 같아진다
  const annotations = db
    .prepare(`SELECT * FROM annotations WHERE doc_id = ? AND file_id = ? ORDER BY page, z, id`)
    .all(docId, source.id);

  for (const row of annotations) {
    try {
      row.data = JSON.parse(row.data_json || '{}');
    } catch {
      row.data = {};
    }
  }

  const steps =
    includeApprovalBox
      ? db
          .prepare(
            `SELECT s.*, u.name AS approver_name, u.rank_title AS approver_rank,
                    a.name AS acted_by_name,
                    (s.sign_snapshot IS NOT NULL) AS has_snapshot
               FROM approval_steps s
               JOIN users u ON u.id = s.approver_id
               LEFT JOIN users a ON a.id = s.acted_by
              WHERE s.doc_id = ? AND s.round = ?
              ORDER BY s.step_no, s.seq`,
          )
          .all(docId, doc.round)
      : [];

  // 폰트를 먼저 심어야 하는데 서브셋에 넣을 글자를 알아야 하므로,
  // 실제로 그릴 글자를 미리 전부 모은다. 빠뜨리면 그 글자만 빈칸으로 나온다.
  const usedText = [
    doc.doc_no,
    doc.title,
    config.publicBaseUrl,
    draft ? '미결재 · 미리보기' : '',
    ...annotations.map((a) => `${a.data?.text ?? ''}`),
    ...steps.flatMap((s) => [s.approver_name, s.approver_rank, s.acted_by_name, s.acted_at ?? '']),
  ].join(' ');

  const font = await embedKoreanFont(pdfDoc, usedText);
  const embedImage = makeImageEmbedder(pdfDoc);
  const deps = { font, embedImage };
  const pages = pdfDoc.getPages();

  for (const row of annotations) {
    const page = pages[row.page - 1];
    if (!page) continue; // 페이지가 지워졌을 수 있다
    try {
      await drawAnnotation(page, row, deps);
    } catch (e) {
      console.warn(`[finalize] 주석 #${row.id}(${row.type}) 그리기 실패:`, e.message);
    }
  }

  if (includeApprovalBox && pages[0]) {
    await drawApprovalBox(pages[0], steps, deps);
  }

  pages.forEach((page, i) => {
    if (draft) drawDraftWatermark(page, font);
    drawFooter(page, { docNo: doc.doc_no, pageNo: i + 1, pageCount: pages.length, font });
  });

  pdfDoc.setTitle(`${doc.doc_no} ${doc.title}`);
  pdfDoc.setProducer('dhpdf 전자결재');
  pdfDoc.setModificationDate(new Date());

  return pdfDoc.save({ useObjectStreams: false });
}

/** 결재 완료 시점에 호출 — 최종본을 만들어 doc_files 에 저장한다 */
export async function finalizeDocument(docId, userId) {
  const doc = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(docId);
  const bytes = await buildFlattenedPdf(docId, { includeApprovalBox: true, draft: false });

  const safeTitle = doc.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
  const file = await savePdf({
    docId,
    kind: FILE_KIND.FINAL,
    buf: Buffer.from(bytes),
    origName: `${doc.doc_no}_${safeTitle}.pdf`,
    userId,
  });

  console.log(`[finalize] ${doc.doc_no} 최종본 생성 — ${(file.size / 1024).toFixed(0)}KB, sha256 ${file.sha256.slice(0, 12)}…`);
  return file;
}
