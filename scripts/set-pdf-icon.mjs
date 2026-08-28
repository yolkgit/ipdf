/**
 * 탐색기에서 PDF 파일에 iPDF 아이콘이 붙도록 등록한다.
 *
 *   등록:    node scripts/set-pdf-icon.mjs
 *   되돌림:  node scripts/set-pdf-icon.mjs --restore
 *   확인만:  node scripts/set-pdf-icon.mjs --dry-run
 *
 * 왜 필요한가 —
 *   웨일(크롬 계열)로 앱을 설치하면 .pdf 를 열 프로그램(ProgID)은 만들어지는데
 *   그 ProgID 의 DefaultIcon 이 ',0' — 경로가 빈 채로 남는다. 그래서 PDF 가
 *   빈 흰 문서로 보인다. 앱을 지웠다 다시 설치하면 이 값이 또 초기화되므로,
 *   그때마다 이 스크립트를 다시 돌리면 된다.
 *
 * 손대는 범위 —
 *   내 계정(HKCU)의 "아이콘" 값 하나뿐이라 관리자 권한이 필요 없다.
 *   ⚠ 어떤 프로그램으로 열지(연결 프로그램)는 건드리지 않는다. 그림만 바꾼다.
 *   바꾸기 전 값을 파일에 적어 두므로 --restore 로 되돌릴 수 있다.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ICON = path.join(ROOT, 'public', 'icons', 'pdf-file.ico');
const BACKUP = path.join(ROOT, 'scripts', '.pdf-icon-backup.json');

const USER_CHOICE =
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.pdf\\UserChoice';

const dryRun = process.argv.includes('--dry-run');
const restore = process.argv.includes('--restore');

if (process.platform !== 'win32') {
  console.error('Windows 전용입니다. (macOS·리눅스는 아이콘을 이렇게 지정하지 않습니다)');
  process.exit(1);
}

/** reg query 를 돌려 출력을 얻는다. 키가 없으면 null */
function regQuery(args) {
  try {
    return execFileSync('reg', ['query', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null; // 키가 없으면 reg 가 1 로 끝난다
  }
}

/**
 * reg query 출력에서 값을 꺼낸다.
 *
 * ⚠ 한글 윈도우는 기본값 이름을 '(기본값)' 으로 찍는다.
 *   그래서 '(Default)' 로 이름을 맞추면 안 되고, 'REG_종류' 가 든 줄을 찾아 그 뒤를 값으로 본다.
 */
function regValue(out, name = null) {
  if (!out) return null;
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(.+?)\s{2,}(REG_\w+)\s{2,}(.*)$/.exec(line);
    if (!m) continue;
    if (name && m[1].trim() !== name) continue;
    return m[3];
  }
  return null;
}

/** 탐색기에게 아이콘을 다시 그리라고 알린다 */
function refreshIcons() {
  try {
    execFileSync('ie4uinit.exe', ['-show'], { stdio: 'ignore' });
    console.log('  아이콘 캐시를 새로 고쳤습니다.');
  } catch {
    console.log('  (캐시 갱신에 실패했습니다. 탐색기를 다시 시작해 주세요.)');
  }
}

// ─────────────────────────  지금 .pdf 를 여는 프로그램 찾기  ─────────────────────────

const progId = regValue(regQuery([USER_CHOICE, '/v', 'ProgId']), 'ProgId');

if (!progId) {
  console.error('\n.pdf 의 연결 프로그램을 찾지 못했습니다.');
  console.error('PDF 파일에 오른쪽 클릭 → 연결 프로그램 → iPDF 를 먼저 지정해 주세요.');
  process.exit(1);
}

const iconKey = `HKCU\\SOFTWARE\\Classes\\${progId}\\DefaultIcon`;
const before = regValue(regQuery([iconKey, '/ve']));

console.log(`\n  .pdf 연결 프로그램 : ${progId}`);
console.log(`  지금 아이콘 값     : ${before === null ? '(설정 없음)' : `'${before}'`}`);

// ─────────────────────────────  되돌리기  ─────────────────────────────

if (restore) {
  if (!existsSync(BACKUP)) {
    console.error('\n되돌릴 기록이 없습니다. (등록한 적이 없거나 기록 파일을 지웠습니다)');
    process.exit(1);
  }
  const saved = JSON.parse(readFileSync(BACKUP, 'utf8'));
  const key = `HKCU\\SOFTWARE\\Classes\\${saved.progId}\\DefaultIcon`;

  if (dryRun) {
    console.log(`\n  [확인만] 되돌릴 값: ${saved.value === null ? '(키 삭제)' : `'${saved.value}'`}\n`);
    process.exit(0);
  }

  if (saved.value === null) {
    execFileSync('reg', ['delete', key, '/f'], { stdio: 'ignore' });
    console.log('\n  아이콘 설정을 지웠습니다 (등록 전 상태).');
  } else {
    execFileSync('reg', ['add', key, '/ve', '/t', 'REG_EXPAND_SZ', '/d', saved.value, '/f'], { stdio: 'ignore' });
    console.log(`\n  예전 값으로 되돌렸습니다: '${saved.value}'`);
  }
  rmSync(BACKUP, { force: true });
  refreshIcons();
  process.exit(0);
}

// ─────────────────────────────  등록  ─────────────────────────────

if (!existsSync(ICON)) {
  console.error(`\n아이콘 파일이 없습니다: ${ICON}`);
  console.error('먼저 `npm run icons` 로 아이콘을 만들어 주세요.');
  process.exit(1);
}

const value = `${ICON},0`;

if (before === value) {
  console.log('\n  이미 이 아이콘으로 등록되어 있습니다. 그림만 새로 고칩니다.');
  if (!dryRun) refreshIcons();
  process.exit(0);
}

if (dryRun) {
  console.log('\n  [확인만] 아무것도 바꾸지 않았습니다. 실제로 실행하면 이렇게 됩니다:\n');
  console.log(`    reg add "${iconKey}" /ve /t REG_EXPAND_SZ /d "${value}" /f`);
  console.log('    ie4uinit.exe -show\n');
  process.exit(0);
}

// 바꾸기 전 값을 남긴다 (없었으면 null → 되돌릴 때 키를 지운다)
writeFileSync(BACKUP, JSON.stringify({ progId, value: before }, null, 2), 'utf8');

try {
  execFileSync('reg', ['add', iconKey, '/ve', '/t', 'REG_EXPAND_SZ', '/d', value, '/f'], { stdio: 'ignore' });
} catch (e) {
  console.error('\n아이콘을 등록하지 못했습니다:', e.message);
  process.exit(1);
}

console.log(`\n  등록했습니다 → ${value}`);
refreshIcons();

console.log(`
  탐색기에서 F5 를 누르면 PDF 파일이 새 아이콘으로 바뀝니다.
  그래도 그대로면 작업 관리자에서 'Windows 탐색기'를 다시 시작해 주세요.

  되돌리려면:  node scripts/set-pdf-icon.mjs --restore
`);