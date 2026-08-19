// 좁은 상자에 긴 한글을 넣었을 때 무엇이 실제로 들어가는지 본다.
import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import subsetFont from 'subset-font';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { config } from '../server/config.js';
import { wrapText } from '../server/pdfdraw.js';

const text = '아주 긴 한글 문장을 좁은 상자에 넣어 줄바꿈과 잘림이 제대로 동작하는지 확인한다. '.repeat(3);

const full = await readFile(config.fontPath);
const doc = await PDFDocument.create();
doc.registerFontkit(fontkit);
const subset = await subsetFont(full, [...new Set(text + 'ABC123')].join(''), { targetFormat: 'truetype' });
const font = await doc.embedFont(subset, { subset: false });

const page = doc.addPage([300, 200]);
const lines = wrapText(text, font, 11, 120);
console.log('wrapText 결과 (앞 6줄):');
lines.slice(0, 6).forEach((l, i) => console.log(`  ${i}: "${l}"`));

let y = 180;
for (const line of lines.slice(0, 4)) {
  page.drawText(line, { x: 10, y, size: 11, font, color: rgb(0, 0, 0) });
  y -= 15;
}
const bytes = await doc.save();

const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
const items = (await (await pdf.getPage(1)).getTextContent()).items;
console.log('\n추출 항목:');
items.forEach((it) => console.log(`  "${it.str}"`));
console.log('\njoin(""):', JSON.stringify(items.map((i) => i.str).join('')));
