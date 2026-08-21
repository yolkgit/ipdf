/**
 * Windows 자동 시작 등록.
 *
 *   등록:  node scripts/setup-windows.mjs
 *   해제:  node scripts/setup-windows.mjs --uninstall
 *
 * 컴퓨터를 켤 때마다 PDF 편집기 서버가 창 없이 조용히 뜨도록 만든다.
 * 이걸 해 두면 PDF를 더블클릭했을 때 언제든 바로 열린다.
 *
 * 하는 일은 시작프로그램 폴더에 작은 실행 스크립트를 하나 넣는 것뿐이다.
 */
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT) || 3009;

const STARTUP = path.join(
  os.homedir(),
  'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup',
);
const LAUNCHER = path.join(ROOT, 'dhpdf-server.vbs');
const STARTUP_LINK = path.join(STARTUP, 'dhpdf-server.vbs');

const uninstall = process.argv.includes('--uninstall');

if (process.platform !== 'win32') {
  console.error('이 스크립트는 Windows 전용입니다.');
  console.error('macOS·리눅스에서는 `npm start` 를 직접 실행하거나 서비스로 등록하세요.');
  process.exit(1);
}

// ─────────────────────────────  해제  ─────────────────────────────

if (uninstall) {
  for (const p of [STARTUP_LINK, LAUNCHER]) {
    if (existsSync(p)) {
      rmSync(p, { force: true });
      console.log(`  지움: ${p}`);
    }
  }
  console.log('\n자동 시작을 해제했습니다.');
  console.log('이미 떠 있는 서버는 작업 관리자에서 node.exe 를 끝내거나 컴퓨터를 다시 켜면 사라집니다.');
  console.log('앱 설치까지 없애려면 Edge/Chrome 의 앱 목록에서 "PDF 편집기"를 제거하세요.');
  process.exit(0);
}

// ─────────────────────────────  등록  ─────────────────────────────

// 창을 띄우지 않고 서버를 켜는 작은 스크립트.
// 이미 켜져 있으면 node 가 포트 충돌로 바로 끝나므로 중복 실행은 걱정하지 않아도 된다.
const vbs = `' dhpdf PDF 편집기 — 창 없이 서버를 켠다
' 해제: node scripts/setup-windows.mjs --uninstall
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "${ROOT.replace(/"/g, '""')}"
shell.Run "node server.js", 0, False
`;

writeFileSync(LAUNCHER, `﻿${vbs}`, 'utf8'); // BOM 을 붙여야 한글 주석이 깨지지 않는다
console.log(`  만듦: ${LAUNCHER}`);

if (!existsSync(STARTUP)) mkdirSync(STARTUP, { recursive: true });
writeFileSync(STARTUP_LINK, `﻿${vbs}`, 'utf8');
console.log(`  등록: ${STARTUP_LINK}`);

// 지금 바로 한 번 띄운다
try {
  execFileSync('wscript.exe', [LAUNCHER], { stdio: 'ignore' });
  console.log('  서버를 지금 켰습니다.');
} catch {
  console.log('  (서버 자동 실행에 실패했습니다. `npm start` 로 직접 켜 주세요.)');
}

console.log(`
─────────────────────────────────────────────
 이제 컴퓨터를 켤 때마다 서버가 저절로 뜹니다.
─────────────────────────────────────────────

남은 것은 딱 두 단계입니다.

 1) 앱으로 설치하기
    Edge 또는 Chrome 으로  http://localhost:${PORT}  접속
    주소창 오른쪽 끝의 설치 아이콘(⊞ 또는 ⤓) 클릭 → "설치"

 2) PDF 의 연결 프로그램으로 지정하기
    아무 PDF 파일에 마우스 오른쪽 클릭
    → 연결 프로그램 → 다른 앱 선택
    → "PDF 편집기" 고르고 [항상 이 앱을 사용] 체크

 이제 어디서든 PDF를 더블클릭하면 이 프로그램으로 열립니다.
 고친 뒤 Ctrl+S 를 누르면 그 파일에 그대로 덮어씁니다.

 되돌리려면:  node scripts/setup-windows.mjs --uninstall
`);
