-- dhpdf 스키마.  db.js가 시작할 때마다 실행하므로 모든 문장은 IF NOT EXISTS 여야 한다.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ─────────────────────────────  조직 / 계정  ─────────────────────────────

CREATE TABLE IF NOT EXISTS departments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  parent_id  INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_dept_parent ON departments(parent_id);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  emp_no        TEXT    NOT NULL UNIQUE,          -- 사번 (로그인 ID)
  name          TEXT    NOT NULL,
  dept_id       INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  rank_title    TEXT    NOT NULL DEFAULT '',      -- 직급: 사원/대리/과장/부장/대표이사
  role          TEXT    NOT NULL DEFAULT 'user',  -- admin | user
  password_hash TEXT    NOT NULL,
  salt          TEXT    NOT NULL,
  must_change_pw INTEGER NOT NULL DEFAULT 0,
  email         TEXT    NOT NULL DEFAULT '',
  phone         TEXT    NOT NULL DEFAULT '',
  sign_image    BLOB,                             -- 서명 PNG (본인이 등록)
  stamp_image   BLOB,                             -- 도장 PNG
  sort_order    INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_users_dept ON users(dept_id);

-- 대결(위임): 휴가 등으로 자리를 비울 때 대신 결재할 사람
CREATE TABLE IF NOT EXISTS delegations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delegate_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_date  TEXT    NOT NULL,   -- YYYY-MM-DD (양끝 포함)
  end_date    TEXT    NOT NULL,
  reason      TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_deleg_user ON delegations(user_id, start_date, end_date);

CREATE TABLE IF NOT EXISTS sessions (
  sid        TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip         TEXT    NOT NULL DEFAULT '',
  ua         TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  expires_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ─────────────────────────────  양식 템플릿  ─────────────────────────────

CREATE TABLE IF NOT EXISTS templates (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  category          TEXT    NOT NULL DEFAULT '일반',
  description       TEXT    NOT NULL DEFAULT '',
  file_id           INTEGER,                     -- doc_files.id (템플릿 PDF)
  default_line_json TEXT    NOT NULL DEFAULT '[]', -- 기본 결재선
  active            INTEGER NOT NULL DEFAULT 1,
  sort_order        INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ─────────────────────────────  문서  ─────────────────────────────

CREATE TABLE IF NOT EXISTS documents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no       TEXT    NOT NULL UNIQUE,          -- 예: 2026-0001
  title        TEXT    NOT NULL,
  body         TEXT    NOT NULL DEFAULT '',      -- 기안 사유/본문
  template_id  INTEGER REFERENCES templates(id) ON DELETE SET NULL,
  drafter_id   INTEGER NOT NULL REFERENCES users(id),
  dept_id      INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  status       TEXT    NOT NULL DEFAULT 'draft',
  urgency      TEXT    NOT NULL DEFAULT 'normal',
  current_step INTEGER,                          -- 진행 중인 step_no
  round        INTEGER NOT NULL DEFAULT 1,       -- 반려 후 재상신하면 +1
  created_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  submitted_at TEXT,
  closed_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_doc_drafter ON documents(drafter_id, status);
CREATE INDEX IF NOT EXISTS idx_doc_status  ON documents(status, created_at DESC);

CREATE TABLE IF NOT EXISTS doc_files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id      INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL DEFAULT 'original',  -- original | final
  version     INTEGER NOT NULL DEFAULT 1,
  orig_name   TEXT    NOT NULL,                     -- 사용자가 올린 원래 파일명
  stored_name TEXT    NOT NULL,                     -- 디스크상 UUID 파일명
  size        INTEGER NOT NULL,
  sha256      TEXT    NOT NULL,
  page_count  INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id),
  created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_files_doc  ON doc_files(doc_id, kind, version DESC);
CREATE INDEX IF NOT EXISTS idx_files_hash ON doc_files(sha256);

-- 주석은 원본 PDF를 건드리지 않고 좌표만 보관한다.
-- 결재 완료 시 서버(finalize.js)가 원본 + 주석을 합성해 최종본을 만든다.
CREATE TABLE IF NOT EXISTS annotations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  file_id    INTEGER NOT NULL REFERENCES doc_files(id) ON DELETE CASCADE,
  page       INTEGER NOT NULL,          -- 1-based
  type       TEXT    NOT NULL,
  x          REAL    NOT NULL DEFAULT 0, -- PDF pt, 좌하단 원점, 회전 미적용
  y          REAL    NOT NULL DEFAULT 0,
  w          REAL    NOT NULL DEFAULT 0,
  h          REAL    NOT NULL DEFAULT 0,
  rotation   REAL    NOT NULL DEFAULT 0,
  z          INTEGER NOT NULL DEFAULT 0,
  data_json  TEXT    NOT NULL DEFAULT '{}',
  author_id  INTEGER NOT NULL REFERENCES users(id),
  locked     INTEGER NOT NULL DEFAULT 0, -- 결재 도장 등 사용자가 못 지우는 것
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_annot_file ON annotations(file_id, page);
CREATE INDEX IF NOT EXISTS idx_annot_doc  ON annotations(doc_id);

-- ─────────────────────────────  결재선  ─────────────────────────────

CREATE TABLE IF NOT EXISTS approval_steps (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id        INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  step_no       INTEGER NOT NULL,          -- 같은 번호 = 병렬(합의)
  seq           INTEGER NOT NULL DEFAULT 0, -- 같은 step_no 내 표시 순서
  approver_id   INTEGER NOT NULL REFERENCES users(id),
  kind          TEXT    NOT NULL DEFAULT 'approve',
  can_arbitrate INTEGER NOT NULL DEFAULT 0, -- 전결 권한 부여 여부
  status        TEXT    NOT NULL DEFAULT 'waiting',
  comment       TEXT    NOT NULL DEFAULT '',
  acted_at      TEXT,
  acted_by      INTEGER REFERENCES users(id), -- 대결 시 실제 처리자
  sign_snapshot BLOB,                         -- 결재 당시 도장/서명 사본 (이후 변경돼도 불변)
  round         INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_step_doc      ON approval_steps(doc_id, round, step_no, seq);
CREATE INDEX IF NOT EXISTS idx_step_approver ON approval_steps(approver_id, status);

-- ─────────────────────────────  감사 / 설정  ─────────────────────────────

CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id      INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT    NOT NULL,
  detail_json TEXT    NOT NULL DEFAULT '{}',
  ip          TEXT    NOT NULL DEFAULT '',
  ua          TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_audit_doc  ON audit_log(doc_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
