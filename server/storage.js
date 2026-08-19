import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { config } from './config.js';
import { db } from './db.js';
import { FILE_KIND, MAX_IMAGE_BYTES } from '../shared/constants.mjs';

const PDF_MAGIC = Buffer.from('%PDF-');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** 저장 파일명은 항상 UUID. 사용자가 준 이름은 DB에만 두어 경로 조작을 원천 차단한다. */
const storedPath = (storedName) => path.join(config.fileDir, path.basename(storedName));

// ─────────────────────────────  검증  ─────────────────────────────

export function assertPdf(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HttpError(400, '빈 파일입니다.');
  if (buf.length > config.maxUploadBytes) {
    throw new HttpError(413, `파일이 너무 큽니다. 최대 ${Math.floor(config.maxUploadBytes / 1024 / 1024)}MB`);
  }
  // %PDF- 는 파일 선두 1KB 안에 있어야 한다(일부 PDF는 앞에 쓰레기 바이트가 붙는다)
  if (buf.subarray(0, 1024).indexOf(PDF_MAGIC) === -1) {
    throw new HttpError(400, 'PDF 파일이 아닙니다.');
  }
}

/** 서명/도장 이미지. data:URL 문자열을 받아 Buffer로 돌려준다. */
export function decodeImageDataUrl(dataUrl, label = '이미지') {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new HttpError(400, `${label}는 PNG 또는 JPEG여야 합니다.`);
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new HttpError(413, `${label}가 너무 큽니다. 최대 ${MAX_IMAGE_BYTES / 1024 / 1024}MB`);
  }
  const ok = buf.subarray(0, 8).equals(PNG_MAGIC) || buf.subarray(0, 3).equals(JPG_MAGIC);
  if (!ok) throw new HttpError(400, `${label} 형식이 올바르지 않습니다.`);
  return buf;
}

// ─────────────────────────────  저장 / 조회  ─────────────────────────────

/**
 * PDF를 디스크에 쓰고 doc_files 행을 만든다.
 * 같은 문서에 같은 kind가 이미 있으면 version을 올린다(원본 이력 보존).
 */
export async function savePdf({ docId, kind = FILE_KIND.ORIGINAL, buf, origName, userId }) {
  assertPdf(buf);

  let pageCount = 0;
  try {
    const pdf = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false });
    pageCount = pdf.getPageCount();
  } catch (e) {
    throw new HttpError(400, `PDF를 읽을 수 없습니다. 손상되었거나 암호가 걸린 파일일 수 있습니다. (${e.message})`);
  }
  if (pageCount === 0) throw new HttpError(400, '페이지가 없는 PDF입니다.');

  const storedName = `${crypto.randomUUID()}.pdf`;
  await fsp.writeFile(storedPath(storedName), buf);

  const prev = db
    .prepare(`SELECT MAX(version) AS v FROM doc_files WHERE doc_id = ? AND kind = ?`)
    .get(docId, kind);

  const info = db
    .prepare(
      `INSERT INTO doc_files (doc_id, kind, version, orig_name, stored_name, size, sha256, page_count, uploaded_by)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      docId,
      kind,
      (prev?.v ?? 0) + 1,
      sanitizeName(origName),
      storedName,
      buf.length,
      sha256(buf),
      pageCount,
      userId,
    );

  return getFile(info.lastInsertRowid);
}

export const getFile = (id) => db.prepare(`SELECT * FROM doc_files WHERE id = ?`).get(id);

/** 문서의 현재 유효 파일 (최종본이 있으면 최종본, 없으면 최신 원본) */
export function currentFileOf(docId) {
  return (
    db
      .prepare(
        `SELECT * FROM doc_files WHERE doc_id = ? AND kind = 'final' ORDER BY version DESC LIMIT 1`,
      )
      .get(docId) ??
    db
      .prepare(
        `SELECT * FROM doc_files WHERE doc_id = ? AND kind = 'original' ORDER BY version DESC LIMIT 1`,
      )
      .get(docId)
  );
}

/** 문서의 최신 원본 (주석 좌표의 기준이 되는 파일) */
export const originalFileOf = (docId) =>
  db
    .prepare(`SELECT * FROM doc_files WHERE doc_id = ? AND kind = 'original' ORDER BY version DESC LIMIT 1`)
    .get(docId);

export const readFileBytes = (file) => fsp.readFile(storedPath(file.stored_name));

export const fileStream = (file) => fs.createReadStream(storedPath(file.stored_name));

export async function deleteFileRow(file) {
  db.prepare(`DELETE FROM doc_files WHERE id = ?`).run(file.id);
  await fsp.rm(storedPath(file.stored_name), { force: true });
}

// ─────────────────────────────  응답 헬퍼  ─────────────────────────────

/**
 * 한글 파일명은 latin1 헤더에 그대로 못 넣는다. RFC 5987 filename* 을 쓰고,
 * 구형 클라이언트용 ASCII fallback을 함께 준다.
 */
export function contentDisposition(name, { inline = false } = {}) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function sendPdf(res, file, { inline = false, downloadName } = {}) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', file.size);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', contentDisposition(downloadName || file.orig_name, { inline }));
  fileStream(file).pipe(res);
}

function sanitizeName(name) {
  return String(name || 'document.pdf')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .slice(0, 200);
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
