// 서버와 브라우저가 함께 쓰는 상수. 서버는 import, 브라우저는 /shared/constants.mjs 로 로드.

/** 문서 상태 */
export const DOC_STATUS = {
  DRAFT: 'draft', // 기안 작성 중 (아직 상신 전)
  PENDING: 'pending', // 결재 진행 중
  APPROVED: 'approved', // 결재 완료
  REJECTED: 'rejected', // 반려됨 (기안자에게 돌아감)
  CANCELED: 'canceled', // 기안자가 폐기
};

export const DOC_STATUS_LABEL = {
  draft: '임시저장',
  pending: '결재중',
  approved: '결재완료',
  rejected: '반려',
  canceled: '폐기',
};

/** 결재선 항목의 종류 */
export const STEP_KIND = {
  APPROVE: 'approve', // 결재 — 승인해야 다음 단계로
  AGREE: 'agree', // 합의 — 같은 단계 전원 동의 필요
  REFER: 'refer', // 참조 — 열람만, 진행에 영향 없음
};

export const STEP_KIND_LABEL = { approve: '결재', agree: '합의', refer: '참조' };

/** 결재선 항목의 진행 상태 */
export const STEP_STATUS = {
  WAITING: 'waiting', // 내 차례 아직 아님 (참조자에게는 '미열람')
  CURRENT: 'current', // 지금 이 사람이 처리할 차례
  APPROVED: 'approved', // 승인함
  REJECTED: 'rejected', // 반려함
  ARBITRATED: 'arbitrated', // 전결 처리함 (이후 단계는 skipped)
  SKIPPED: 'skipped', // 전결/반려로 건너뛰어짐
  VIEWED: 'viewed', // 참조자가 열람함
};

export const STEP_STATUS_LABEL = {
  waiting: '대기',
  current: '결재차례',
  approved: '승인',
  rejected: '반려',
  arbitrated: '전결',
  skipped: '생략',
  viewed: '열람',
};

/** 참조는 진행을 막지 않는다 — 결재선 진행 계산에서 제외되는 종류 */
export const isProgressKind = (kind) => kind === STEP_KIND.APPROVE || kind === STEP_KIND.AGREE;

/** 더 이상 처리를 기다리지 않는 상태 */
export const isResolvedStatus = (status) =>
  status === STEP_STATUS.APPROVED ||
  status === STEP_STATUS.REJECTED ||
  status === STEP_STATUS.ARBITRATED ||
  status === STEP_STATUS.SKIPPED;

/** 결재자가 취할 수 있는 행위 */
export const APPROVAL_ACTION = {
  APPROVE: 'approve',
  REJECT: 'reject',
  ARBITRATE: 'arbitrate', // 전결 — 이 단계에서 종결
};

/**
 * 주석(오버레이) 종류.
 * 좌표는 모두 "회전 적용 전 PDF 사용자 공간"(좌하단 원점, 1pt 단위)에 저장한다.
 * 화면 좌표 변환은 뷰어의 viewport.convertToPdfPoint 한 곳에서만 처리한다.
 */
export const ANNOT = {
  TEXT: 'text', // 텍스트 박스
  HIGHLIGHT: 'highlight', // 형광펜
  RECT: 'rect',
  ELLIPSE: 'ellipse',
  LINE: 'line',
  ARROW: 'arrow',
  INK: 'ink', // 자유 곡선 (손글씨)
  IMAGE: 'image', // 이미지 삽입
  SIGN: 'sign', // 서명 이미지
  STAMP: 'stamp', // 도장 이미지
  TEXTEDIT: 'textedit', // 원본 텍스트 덮어쓰기 (배경 사각형 + 새 텍스트)
};

/** 파일 종류 */
export const FILE_KIND = {
  ORIGINAL: 'original', // 업로드된 원본 (절대 수정하지 않음)
  FINAL: 'final', // 결재 완료 후 서버가 생성한 최종본
};

export const USER_ROLE = { ADMIN: 'admin', USER: 'user' };

export const URGENCY = { NORMAL: 'normal', URGENT: 'urgent' };
export const URGENCY_LABEL = { normal: '보통', urgent: '긴급' };

/** 업로드 허용 한도 및 형식 */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** 감사로그 액션 이름 */
export const AUDIT = {
  LOGIN: 'login',
  LOGIN_FAIL: 'login_fail',
  LOGOUT: 'logout',
  DOC_CREATE: 'doc_create',
  DOC_VIEW: 'doc_view',
  DOC_UPDATE: 'doc_update',
  DOC_DELETE: 'doc_delete',
  DOC_DOWNLOAD: 'doc_download',
  FILE_UPLOAD: 'file_upload',
  FILE_REPLACE: 'file_replace',
  ANNOT_SAVE: 'annot_save',
  SUBMIT: 'submit',
  APPROVE: 'approve',
  REJECT: 'reject',
  ARBITRATE: 'arbitrate',
  WITHDRAW: 'withdraw',
  FINALIZE: 'finalize',
  USER_CREATE: 'user_create',
  USER_UPDATE: 'user_update',
  DEPT_UPDATE: 'dept_update',
  TEMPLATE_UPDATE: 'template_update',
};
