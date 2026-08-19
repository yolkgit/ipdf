/**
 * 원본 텍스트 고치기 — 제한적으로 동작한다.
 *
 * PDF는 워드 문서가 아니라 "글자를 어디에 찍을지"만 적힌 그림에 가깝다.
 * 그래서 글자를 진짜로 편집할 수는 없고, 원래 글자를 배경색으로 덮은 뒤
 * 그 자리에 새 글자를 얹는 방식(redact & retype)으로 흉내 낸다.
 *
 * 한계 (사용자에게 반드시 안내한다):
 *   - 문단이 다시 흐르지 않는다. 글자가 길어지면 옆으로 넘친다.
 *   - 원본 폰트를 재현하지 못한다. 최종본은 Noto Sans KR 로 그려진다.
 *   - 스캔(이미지) PDF는 글자 정보가 없어 손댈 수 없다.
 */
import { ANNOT } from '../../shared/constants.mjs';
import { $, html, modal, toast } from '../ui.js';

export class TextEditMode {
  constructor(viewer, editor) {
    this.viewer = viewer;
    this.editor = editor;
    this.active = false;
    this._layers = new Map();
  }

  async toggle() {
    this.active ? this.disable() : await this.enable();
    return this.active;
  }

  async enable() {
    this.active = true;
    this.editor.setTool(null);

    const pages = [...this.viewer.pages.keys()];
    let found = 0;
    for (const n of pages) found += await this._markPage(n);

    if (found === 0) {
      this.disable();
      toast('이 문서에서 고칠 수 있는 글자를 찾지 못했습니다. 스캔한 이미지 PDF일 수 있습니다.', 'err');
      return false;
    }
    toast(`고칠 글줄 ${found}개를 찾았습니다. 파란 칸을 눌러 수정하세요.`);
    return true;
  }

  disable() {
    this.active = false;
    for (const [, nodes] of this._layers) nodes.forEach((n) => n.remove());
    this._layers.clear();
  }

  /** 페이지의 글자를 줄 단위로 묶어 클릭 가능한 칸을 얹는다 */
  async _markPage(pageNo) {
    const layer = this.viewer.layerOf(pageNo);
    if (!layer) return 0;

    const items = await this.viewer.textItems(pageNo);
    const lines = groupIntoLines(items);
    const nodes = [];

    for (const line of lines) {
      const rect = this.viewer.toLayerRect(pageNo, line);
      if (!rect || rect.width < 4 || rect.height < 3) continue;

      const node = document.createElement('div');
      node.className = 'annot--textedit-src';
      node.title = `“${line.text.slice(0, 40)}” — 눌러서 고치기`;
      Object.assign(node.style, {
        left: `${rect.left}px`, top: `${rect.top}px`,
        width: `${rect.width}px`, height: `${rect.height}px`,
        pointerEvents: 'auto',
      });
      node.addEventListener('click', (e) => {
        e.stopPropagation();
        this._editLine(pageNo, line, node);
      });
      layer.appendChild(node);
      nodes.push(node);
    }

    this._layers.set(pageNo, nodes);
    return nodes.length;
  }

  async _editLine(pageNo, line, node) {
    const guessed = this._sampleBackground(pageNo, line);
    let result = null;

    await modal({
      title: '원본 글자 고치기',
      width: 560,
      body: html`
        <div class="field">
          <label>원래 글자</label>
          <div style="padding:8px 11px;background:var(--surface-2);border:1px solid var(--line);border-radius:6px;
                      font-size:13px;color:var(--text-2);word-break:break-all">${line.text}</div>
        </div>
        <div class="field">
          <label for="te-new">고칠 내용</label>
          <textarea id="te-new" data-new rows="3">${line.text}</textarea>
        </div>
        <div class="row">
          <div class="field" style="flex:0 0 auto">
            <label for="te-bg">덮을 배경색</label>
            <input id="te-bg" type="color" data-bg value="${guessed}" style="width:56px;height:36px;padding:2px">
          </div>
          <div class="field" style="flex:0 0 auto">
            <label for="te-size">글자 크기(pt)</label>
            <input id="te-size" type="number" data-size value="${Math.round(line.size * 10) / 10}" step="0.5" min="4" max="72" style="width:90px">
          </div>
          <div class="field">
            <label for="te-color">글자색</label>
            <input id="te-color" type="color" data-color value="#111111" style="width:56px;height:36px;padding:2px">
          </div>
        </div>
        <p class="hint" style="margin-top:4px;line-height:1.65">
          ⚠ 원래 글자를 <b>배경색으로 덮고 새로 쓰는</b> 방식입니다.<br>
          · 글자가 길어지면 옆칸을 침범합니다 (자동 줄바꿈 없음)<br>
          · 최종본의 글꼴은 원본과 달라집니다<br>
          · 배경이 흰색이 아니면 위 배경색을 맞춰 주세요
        </p>`,
      footer: `<button class="btn" data-close="cancel">취소</button>
               <button class="btn btn--primary" data-ok>적용</button>`,
      onMount(body, close, dlg) {
        const ta = $('[data-new]', body);
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
        $('[data-ok]', dlg).addEventListener('click', (e) => {
          e.preventDefault();
          result = {
            text: ta.value,
            bg: $('[data-bg]', body).value,
            size: Number($('[data-size]', body).value) || line.size,
            color: $('[data-color]', body).value,
          };
          close('ok');
        });
      },
    });

    if (!result) return;
    if (result.text === line.text) return; // 바뀐 게 없다

    this.editor._add({
      page: pageNo,
      type: ANNOT.TEXTEDIT,
      // 덮을 때 잔상이 남지 않도록 사방 0.6pt 넉넉히
      x: line.x - 0.6,
      y: line.y - 0.6,
      w: line.w + 1.2,
      h: line.h + 1.2,
      data: {
        text: result.text,
        original: line.text,
        bg: result.bg,
        color: result.color,
        size: result.size,
        padding: 0,
        lineHeight: 1.1,
      },
    });

    node.style.background = 'rgba(21,128,61,.16)';
    node.style.outlineColor = 'var(--ok)';
    node.title = '고쳐졌습니다';
  }

  /**
   * 글줄 바로 위·아래의 화면 픽셀을 읽어 배경색을 추측한다.
   * 표 음영이나 컬러 배경 위의 글자를 고칠 때 흰 사각형이 튀는 것을 줄여 준다.
   */
  _sampleBackground(pageNo, line) {
    const entry = this.viewer.pages.get(pageNo);
    if (!entry?.rendered) return '#ffffff';

    try {
      const ctx = entry.canvas.getContext('2d', { willReadFrequently: true });
      const dpr = entry.canvas.width / parseFloat(entry.canvas.style.width);
      const rect = this.viewer.toLayerRect(pageNo, line);

      const counts = new Map();
      const probe = (px, py) => {
        const x = Math.round(px * dpr);
        const y = Math.round(py * dpr);
        if (x < 0 || y < 0 || x >= entry.canvas.width || y >= entry.canvas.height) return;
        const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
        const key = `${r},${g},${b}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      };

      // 글자 위/아래 2px 지점을 가로로 훑는다 (글자 자체를 피하기 위해)
      for (let i = 0; i <= 10; i++) {
        const px = rect.left + (rect.width * i) / 10;
        probe(px, rect.top - 2);
        probe(px, rect.top + rect.height + 2);
      }

      const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      if (!best) return '#ffffff';
      const [r, g, b] = best[0].split(',').map(Number);
      return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    } catch {
      return '#ffffff';
    }
  }
}

/**
 * 글자 조각들을 한 줄씩 묶는다.
 * pdf.js 는 글자를 잘게 쪼개 주기 때문에 y가 비슷하고 가로로 이어지는 것들을 합쳐야
 * 사람이 "한 줄"이라고 느끼는 단위가 된다.
 */
function groupIntoLines(items) {
  const usable = items.filter((it) => !it.rotated && it.str.trim() && it.size > 1);
  if (!usable.length) return [];

  // 위에서 아래로, 같은 줄이면 왼쪽에서 오른쪽으로
  const sorted = [...usable].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];

  for (const it of sorted) {
    const last = lines.at(-1);
    const sameRow = last && Math.abs(last.baseline - it.y) <= Math.max(1.5, last.size * 0.4);
    // 줄이 같더라도 가로로 너무 멀면(표의 다른 칸) 따로 취급한다
    const near = last && it.x - (last.x + last.w) < last.size * 2.5;

    if (sameRow && near) {
      const gap = it.x - (last.x + last.w);
      last.text += gap > last.size * 0.28 ? ` ${it.str}` : it.str;
      last.w = it.x + it.width - last.x;
      last.size = Math.max(last.size, it.size);
    } else {
      lines.push({ baseline: it.y, x: it.x, w: it.width, size: it.size, text: it.str });
    }
  }

  // 덮을 상자로 바꾼다 — 기준선 아래 디센더까지 포함
  return lines
    .filter((l) => l.text.trim() && l.w > 1)
    .map((l) => ({
      text: l.text,
      size: l.size,
      x: l.x,
      y: l.baseline - l.size * 0.24,
      w: l.w,
      h: l.size * 1.22,
    }));
}

export { groupIntoLines };
