/**
 * 서명 · 도장 보관함 화면.
 *
 * 여러 개를 이름 붙여 등록해 두고 문서마다 골라 찍는다.
 * 이 컴퓨터의 브라우저에만 저장되며 어디로도 올라가지 않는다.
 */
import { $, $$, confirmDialog, esc, fileToDataUrl, html, modal, raw, toast, toastError } from './ui.js';
import { SignPad, makeNameStamp } from './editor/signpad.js';
import { pickFile } from './files.js';
import { MAX_IMAGE_BYTES } from './constants.js';
import {
  KIND, KIND_LABEL, MAX_WIDTH_MM, MIN_WIDTH_MM, addStamp, deleteStamp, listStamps,
  preferredStamp, rememberLast, updateStamp, widthMmOf,
} from './stamplib.js';

/**
 * 보관함 관리 창.
 * @param {'sign'|'stamp'} focus 처음 열 탭
 * @returns {Promise<boolean>} 무언가 추가·수정·삭제했으면 true
 */
export async function openStampSettings(focus = KIND.STAMP) {
  let changed = false;
  let pad = null;
  let tab = focus === KIND.SIGN ? KIND.SIGN : KIND.STAMP;

  await modal({
    title: '내 서명 · 도장',
    width: 640,
    body: html`
      <div class="tabs" data-tabs>
        <button data-tab="stamp" class="${tab === KIND.STAMP ? 'is-active' : ''}">㊞ 도장</button>
        <button data-tab="sign" class="${tab === KIND.SIGN ? 'is-active' : ''}">✒ 서명</button>
      </div>
      <div data-list class="stamplist"></div>
      <div class="btnrow" data-add></div>
      <div data-pad hidden style="margin-top:14px">
        <p class="hint" style="margin-top:0">마우스·손가락으로 그리세요. iPad에서는 Apple Pencil 필압이 반영됩니다.</p>
        <canvas class="signpad" data-signpad style="height:150px"></canvas>
        <div class="btnrow">
          <button class="btn btn--primary btn--sm" data-act="pad-save">저장</button>
          <button class="btn btn--sm" data-act="pad-clear">지우고 다시</button>
          <button class="btn btn--sm btn--ghost" data-act="pad-cancel">취소</button>
        </div>
      </div>`,
    footer: '<button class="btn" data-close="ok">닫기</button>',

    onMount(body, close) {
      const listEl = $('[data-list]', body);
      const addEl = $('[data-add]', body);
      const padEl = $('[data-pad]', body);

      const draw = async () => {
        const items = await listStamps(tab);
        listEl.innerHTML = items.length
          ? items.map((it) => html`
              <div class="stampitem" data-id="${it.id}">
                <img src="${it.dataUrl}" alt="${it.name}">
                <input class="stampitem__name" value="${it.name}" maxlength="20" data-rename
                       title="이름을 고칠 수 있습니다">
                <label class="stampitem__size" title="문서에 찍힐 가로 크기">
                  <input type="number" data-size value="${widthMmOf(it)}"
                         min="${MIN_WIDTH_MM}" max="${MAX_WIDTH_MM}" step="1"> mm
                </label>
                <button class="btn btn--sm btn--ghost" data-del style="color:var(--danger)">삭제</button>
              </div>`).join('')
          : html`<p class="hint" style="padding:18px 4px">
              등록된 ${KIND_LABEL[tab]}이 없습니다. 아래에서 추가하세요.</p>`;

        addEl.innerHTML = tab === KIND.STAMP
          ? `<button class="btn btn--primary btn--sm" data-act="upload">이미지 올리기</button>
             <button class="btn btn--sm" data-act="make">이름으로 만들기</button>`
          : `<button class="btn btn--primary btn--sm" data-act="draw">직접 그리기</button>
             <button class="btn btn--sm" data-act="upload">이미지 올리기</button>`;
      };

      $('[data-tabs]', body).addEventListener('click', (e) => {
        const next = e.target.closest('[data-tab]')?.dataset.tab;
        if (!next || next === tab) return;
        tab = next;
        for (const b of $('[data-tabs]', body).children) b.classList.toggle('is-active', b.dataset.tab === tab);
        padEl.hidden = true;
        draw();
      });

      // 이름·크기 고치기 — 다 쓰고 포커스를 옮기면 저장된다
      listEl.addEventListener('change', async (e) => {
        const row = e.target.closest('[data-id]');
        if (!row) return;

        if (e.target.matches('[data-rename]')) {
          await updateStamp(row.dataset.id, { name: e.target.value });
          changed = true;
        }
        if (e.target.matches('[data-size]')) {
          const saved = await updateStamp(row.dataset.id, { widthMm: e.target.value });
          e.target.value = widthMmOf(saved); // 범위를 벗어난 값은 되돌려 보여 준다
          changed = true;
        }
      });

      listEl.addEventListener('click', async (e) => {
        if (!e.target.closest('[data-del]')) return;
        const row = e.target.closest('[data-id]');
        const name = $('[data-rename]', row).value;
        if (!(await confirmDialog(`‘${name}’ 을(를) 지울까요?`, { okText: '삭제', danger: true }))) return;
        await deleteStamp(row.dataset.id);
        changed = true;
        toast('삭제했습니다.');
        draw();
      });

      body.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        e.preventDefault();

        try {
          switch (act) {
            case 'upload': {
              const dataUrl = await pickImage();
              if (!dataUrl) return;
              const name = await askText(`${KIND_LABEL[tab]} 이름`, '예: 회사 인감');
              if (name === null) return;
              await addStamp({ kind: tab, dataUrl, name });
              changed = true;
              toast('추가했습니다.', 'ok');
              draw();
              break;
            }

            case 'make': {
              const name = await askText('도장에 넣을 이름', '예: 홍길동');
              if (!name) return;
              await addStamp({ kind: KIND.STAMP, dataUrl: makeNameStamp(name), name });
              changed = true;
              toast('도장을 만들었습니다.', 'ok');
              draw();
              break;
            }

            case 'draw':
              padEl.hidden = false;
              pad ??= new SignPad($('[data-signpad]', body));
              pad.clear();
              padEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
              break;

            case 'pad-clear': pad?.clear(); break;
            case 'pad-cancel': padEl.hidden = true; break;

            case 'pad-save': {
              const dataUrl = pad?.toDataUrl();
              if (!dataUrl) return toast('먼저 서명을 그려 주세요.', 'err');
              const name = await askText('서명 이름', '예: 내 사인');
              if (name === null) return;
              await addStamp({ kind: KIND.SIGN, dataUrl, name });
              changed = true;
              padEl.hidden = true;
              toast('추가했습니다.', 'ok');
              draw();
              break;
            }
            default: break;
          }
        } catch (err) {
          toastError(err);
        }
      });

      draw();
    },
  });

  pad?.destroy();
  return changed;
}

/**
 * 찍을 서명·도장 고르기.
 * 하나뿐이면 묻지 않고 그것을 쓴다 — 매번 창이 뜨면 성가시다.
 * @returns 고른 항목, 취소하면 null
 */
export async function chooseStamp(kind) {
  const items = await listStamps(kind);

  if (items.length === 0) {
    const added = await openStampSettings(kind);
    if (!added) return null;
    return preferredStamp(kind);
  }
  if (items.length === 1) {
    rememberLast(kind, items[0].id);
    return items[0];
  }

  const lastId = (await preferredStamp(kind))?.id;
  let picked = null;

  await modal({
    title: `${KIND_LABEL[kind]} 고르기`,
    width: 520,
    body: html`
      <div class="stamppick">
        ${raw(items.map((it) => html`
          <button class="stamppick__item ${it.id === lastId ? 'is-last' : ''}" data-pick="${it.id}">
            <img src="${it.dataUrl}" alt="${it.name}">
            <span>${it.name}</span>
            <em>${widthMmOf(it)}mm</em>
          </button>`).join(''))}
      </div>
      <p class="hint" style="margin-top:12px">
        고른 뒤 문서를 눌러 찍습니다. 여러 곳에 이어서 찍을 수 있고, 끝내려면 Esc 를 누르세요.<br>
        찍은 뒤에는 끌어서 옮기거나 모서리 손잡이로 크기를 바꿀 수 있습니다.
        늘 쓰는 크기는 <b>보관함 관리</b>에서 mm 로 정해 두세요.</p>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn" data-act="manage">보관함 관리</button>',
    onMount(body, close, dlg) {
      body.addEventListener('click', (e) => {
        const id = e.target.closest('[data-pick]')?.dataset.pick;
        if (!id) return;
        picked = items.find((x) => x.id === id) ?? null;
        if (picked) rememberLast(kind, picked.id);
        close('ok');
      });
      $('[data-act="manage"]', dlg).addEventListener('click', (e) => {
        e.preventDefault();
        picked = 'manage';
        close('manage');
      });
    },
  });

  if (picked === 'manage') {
    await openStampSettings(kind);
    return chooseStamp(kind);
  }
  return picked;
}

// ─────────────────────────────  작은 도우미  ─────────────────────────────

async function pickImage() {
  const file = await pickFile('image/png,image/jpeg');
  if (!file) return null;
  if (file.size > MAX_IMAGE_BYTES) {
    toast(`이미지는 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 이하만 쓸 수 있습니다.`, 'err');
    return null;
  }
  return fileToDataUrl(file);
}

/** 간단한 한 줄 입력. 취소하면 null, 비워 두면 빈 문자열(기본 이름이 붙는다). */
async function askText(label, placeholder) {
  let value = null;
  await modal({
    title: label,
    body: html`
      <div class="field">
        <input class="input" data-field placeholder="${placeholder}" maxlength="20">
        <span class="hint">비워 두면 기본 이름이 붙습니다.</span>
      </div>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>확인</button>',
    onMount(body, close, dlg) {
      const f = $('[data-field]', body);
      f.focus();
      const go = () => { value = f.value.trim(); close('ok'); };
      f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      $('[data-ok]', dlg).addEventListener('click', (e) => { e.preventDefault(); go(); });
    },
  });
  return value;
}

export { esc };
