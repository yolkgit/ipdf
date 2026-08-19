/**
 * 저장 — 화면에 얹은 표시를 원본 PDF에 실제로 구워 새 PDF 바이트를 만든다.
 *
 * 전부 브라우저 안에서 처리한다. PDF가 어디로도 전송되지 않는다.
 */
import { PDFDocument } from 'pdf-lib';
import { drawAnnotation, sanitizeText } from './draw.js';
import { TEXT_TYPES } from '../constants.js';
import { subsetFor } from '../fontsubset.js';

/**
 * @param {Uint8Array} originalBytes 원본 PDF
 * @param {Array} annotations 주석 목록 (PDF 좌표)
 * @param {object} opts
 * @param {(step:string)=>void} opts.onProgress 진행 상황 알림
 * @returns {Promise<Uint8Array>}
 */
export async function buildPdf(originalBytes, annotations = [], { onProgress = () => {} } = {}) {
  onProgress('PDF 여는 중…');
  const pdfDoc = await PDFDocument.load(originalBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const pages = pdfDoc.getPages();
  const items = annotations.filter((a) => pages[a.page - 1]); // 지워진 페이지의 것은 버린다

  // 글자가 들어가는 주석이 있을 때만 폰트를 심는다 (없으면 파일이 커질 이유가 없다)
  let font = null;
  const usedText = items
    .filter((a) => TEXT_TYPES.has(a.type))
    .map((a) => a.data?.text ?? '')
    .join('');

  // ⚠ 서브셋에는 "실제로 그려질 글자"를 넣어야 한다.
  // draw.js 가 없는 글자를 대체(✕→×)한 뒤 그리므로, 대체 후 문자열을 기준으로 잘라낸다.
  const drawnText = sanitizeText(usedText);

  if (drawnText.trim()) {
    onProgress('한글 글꼴 준비 중…');
    if (!globalThis.fontkit) throw new Error('글꼴 모듈(fontkit)을 불러오지 못했습니다. 새로고침해 주세요.');
    pdfDoc.registerFontkit(globalThis.fontkit);
    const subset = await subsetFor(drawnText);
    // ⚠ pdf-lib 의 subset:true 는 쓰지 않는다 — CJK 글리프가 깨진다 (fontsubset.js 주석 참고)
    font = await pdfDoc.embedFont(subset, { subset: false });
  }

  const embedImage = makeImageEmbedder(pdfDoc);
  const deps = { font, embedImage };

  onProgress('표시 그리는 중…');
  // z 순서대로 그려야 겹침이 화면과 같아진다
  const ordered = [...items].sort((a, b) => a.page - b.page || (a.z ?? 0) - (b.z ?? 0));

  for (const a of ordered) {
    try {
      await drawAnnotation(pages[a.page - 1], a, deps);
    } catch (e) {
      console.warn(`${a.type} 주석을 그리지 못했습니다:`, e);
    }
  }

  onProgress('저장 파일 만드는 중…');
  return pdfDoc.save({ useObjectStreams: false });
}

/** data:URL 이미지를 PDF에 심는다 (같은 이미지는 한 번만) */
function makeImageEmbedder(pdfDoc) {
  const cache = new Map();
  return async (src) => {
    if (!src || typeof src !== 'string') return null;
    if (cache.has(src)) return cache.get(src);

    const m = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/.exec(src);
    let img = null;
    if (m) {
      try {
        const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
        img = m[1] === 'png' ? await pdfDoc.embedPng(bytes) : await pdfDoc.embedJpg(bytes);
      } catch (e) {
        console.warn('이미지를 심지 못했습니다:', e);
      }
    }
    cache.set(src, img);
    return img;
  };
}

/** 문서 속성 (제목·작성자 등) 을 바꾼 PDF 바이트 */
export async function setDocumentInfo(bytes, { title, author, subject, keywords } = {}) {
  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  if (title != null) pdfDoc.setTitle(title);
  if (author != null) pdfDoc.setAuthor(author);
  if (subject != null) pdfDoc.setSubject(subject);
  if (keywords != null) pdfDoc.setKeywords(keywords.split(/[,\s]+/).filter(Boolean));
  pdfDoc.setModificationDate(new Date());
  return pdfDoc.save();
}

/** 현재 PDF의 속성 읽기 */
export async function readDocumentInfo(bytes) {
  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const safe = (fn) => {
    try {
      return fn() ?? '';
    } catch {
      return '';
    }
  };
  return {
    title: safe(() => pdfDoc.getTitle()),
    author: safe(() => pdfDoc.getAuthor()),
    subject: safe(() => pdfDoc.getSubject()),
    keywords: safe(() => pdfDoc.getKeywords()),
    producer: safe(() => pdfDoc.getProducer()),
    creationDate: safe(() => pdfDoc.getCreationDate()?.toLocaleString('ko-KR')),
    modificationDate: safe(() => pdfDoc.getModificationDate()?.toLocaleString('ko-KR')),
    pageCount: pdfDoc.getPageCount(),
  };
}
