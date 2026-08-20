/**
 * 주석 종류.
 *
 * 좌표는 모두 "회전 적용 전 PDF 사용자 공간"(좌하단 원점, 1pt 단위)으로 다룬다.
 * 화면 좌표 ↔ PDF 좌표 변환은 viewer/pdfviewer.js 한 곳에서만 한다.
 */
export const ANNOT = {
  TEXT: 'text', // 텍스트 상자
  HIGHLIGHT: 'highlight', // 형광펜
  RECT: 'rect',
  ELLIPSE: 'ellipse',
  LINE: 'line',
  ARROW: 'arrow',
  INK: 'ink', // 자유 곡선 (손글씨)
  IMAGE: 'image', // 이미지 삽입
  SIGN: 'sign', // 서명
  STAMP: 'stamp', // 도장
  TEXTEDIT: 'textedit', // 원본 글자 덮어쓰기
};

export const ANNOT_LABEL = {
  text: '텍스트',
  highlight: '형광펜',
  rect: '사각형',
  ellipse: '원',
  line: '선',
  arrow: '화살표',
  ink: '펜',
  image: '이미지',
  sign: '서명',
  stamp: '도장',
  textedit: '글자 수정',
};

/** 이미지 계열 — 저장할 때 그림으로 처리한다 */
export const IMAGE_TYPES = new Set([ANNOT.IMAGE, ANNOT.SIGN, ANNOT.STAMP]);

/**
 * 회전할 수 있는 것.
 * 선·화살표는 양 끝점이 곧 방향이라 회전 손잡이 대신 끝을 옮겨 각도를 바꾼다.
 */
export const ROTATABLE = new Set([
  ANNOT.IMAGE, ANNOT.SIGN, ANNOT.STAMP,
  ANNOT.TEXT, ANNOT.TEXTEDIT,
  ANNOT.RECT, ANNOT.ELLIPSE, ANNOT.HIGHLIGHT,
  ANNOT.INK,
]);

/** 글자가 들어가는 것 — 폰트 서브셋에 넣을 글자를 여기서 모은다 */
export const TEXT_TYPES = new Set([ANNOT.TEXT, ANNOT.TEXTEDIT]);

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
