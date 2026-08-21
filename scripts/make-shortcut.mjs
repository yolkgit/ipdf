/**
 * 바탕화면에 "PDF 편집기" 바로가기를 만든다.
 *
 *   node scripts/make-shortcut.mjs
 *
 * PDF편집기.bat 을 가리키는 평범한 바로가기(.lnk) 하나를 만들 뿐이다.
 * 필요 없으면 바탕화면에서 그냥 지우면 된다.
 */
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TARGET = path.join(ROOT, 'PDF편집기.bat');
const LINK = path.join(os.homedir(), 'Desktop', 'PDF 편집기.lnk');

if (process.platform !== 'win32') {
  console.error('Windows 전용입니다.');
  process.exit(1);
}
if (!existsSync(TARGET)) {
  console.error(`실행 파일을 찾을 수 없습니다: ${TARGET}`);
  process.exit(1);
}

const esc = (s) => s.replace(/'/g, "''");
const icon = path.join(ROOT, 'public', 'icons', 'app.ico');

try {
  execFileSync('powershell', ['-NoProfile', '-Command',
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${esc(LINK)}');` +
    `$s.TargetPath = '${esc(TARGET)}';` +
    `$s.WorkingDirectory = '${esc(ROOT)}';` +
    `$s.Description = 'PDF를 열어 표시하고 고쳐 저장합니다';` +
    (existsSync(icon) ? `$s.IconLocation = '${esc(icon)}';` : '') +
    `$s.Save()`], { stdio: 'inherit' });

  console.log(`\n  바탕화면에 바로가기를 만들었습니다.\n    ${LINK}\n`);
  console.log('  지우려면 바탕화면에서 그냥 삭제하면 됩니다.\n');
} catch (e) {
  console.error('바로가기를 만들지 못했습니다:', e.message);
  console.error(`직접 만드시려면 이 파일의 바로가기를 만드세요:\n  ${TARGET}`);
  process.exit(1);
}
