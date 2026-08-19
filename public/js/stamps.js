/**
 * 내 서명 · 도장 등록 화면.
 * 이 PC의 브라우저에만 저장되고 서버로 올라가지 않는다.
 */
import { $, confirmDialog, fileToDataUrl, html, modal, raw, toast } from './ui.js';
import { SignPad, getMyStamp, makeNameStamp, setMyStamp } from './editor/signpad.js';
import { pickFile } from './files.js';
import { MAX_IMAGE_BYTES } from './constants.js';

/**
 * @param {'sign'|'stamp'} focus 처음에 열 탭
 * @returns {Promise<boolean>} 저장했으면 true
 */
export async function openStampSettings(focus = 'sign') {
  let saved = false;
  let pad = null;

  await modal({
    title: '내 서명 · 도장',
    width: 620,
    body: html`
      <div class="tabs" data-tabs>
        <button data-tab="sign" class="${focus === 'sign' ? 'is-active' : ''}">✒ 서명</button>
        <button data-tab="stamp" class="${focus === 'stamp' ? 'is-active' : ''}">㊞ 도장</button>
      </div>

      <section data-panel="sign" ${raw(focus === 'sign' ? '' : 'hidden')}>
        <p class="hint">마우스·손가락으로 그리세요. iPad에서는 Apple Pencil 필압이 반영됩니다.</p>
        <canvas class="signpad" data-signpad style="height:150px"></canvas>
        <div class="btnrow">
          <button class="btn btn--primary btn--sm" data-act="sign-save">이 서명 저장</button>
          <button class="btn btn--sm" data-act="sign-clear">지우고 다시</button>
          <button class="btn btn--sm" data-act="sign-upload">이미지로 올리기</button>
        </div>
        <div class="stamp-current" data-current="sign"></div>
      </section>

      <section data-panel="stamp" ${raw(focus === 'stamp' ? '' : 'hidden')}>
        <p class="hint">
          실제 인감을 흰 종이에 찍어 사진을 찍고 배경을 지운 PNG를 올리면 가장 깔끔합니다.
          도장 파일이 없으면 이름으로 임시 도장을 만들 수 있습니다.
        </p>
        <div class="btnrow">
          <button class="btn btn--primary btn--sm" data-act="stamp-upload">도장 이미지 올리기</button>
          <button class="btn btn--sm" data-act="stamp-make">이름으로 만들기</button>
        </div>
        <div class="stamp-current" data-current="stamp"></div>
      </section>`,
    footer: '<button class="btn" data-close="ok">닫기</button>',

    onMount(body, close, dlg) {
      const drawCurrent = (kind) => {
        const url = getMyStamp(kind);
        $(`[data-current="${kind}"]`, body).innerHTML = url
          ? html`<div class="stamp-current__row">
              <img src="${url}" alt="${kind === 'sign' ? '내 서명' : '내 도장'}">
              <button class="btn btn--sm btn--ghost" data-act="${kind}-delete" style="color:var(--danger)">삭제</button>
            </div>`
          : '<p class="hint">아직 저장된 것이 없습니다.</p>';
      };

      drawCurrent('sign');
      drawCurrent('stamp');
      pad = new SignPad($('[data-signpad]', body));

      $('[data-tabs]', body).addEventListener('click', (e) => {
        const tab = e.target.closest('[data-tab]')?.dataset.tab;
        if (!tab) return;
        for (const b of $('[data-tabs]', body).children) b.classList.toggle('is-active', b.dataset.tab === tab);
        for (const p of body.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== tab;
      });

      body.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        e.preventDefault();

        const store = (kind, url) => {
          if (!setMyStamp(kind, url)) return toast('이 브라우저에서는 저장할 수 없습니다.', 'err');
          saved = true;
          drawCurrent(kind);
          toast(`${kind === 'sign' ? '서명' : '도장'}을 저장했습니다.`, 'ok');
        };

        switch (act) {
          case 'sign-save': {
            const url = pad.toDataUrl();
            if (!url) return toast('먼저 서명을 그려 주세요.', 'err');
            store('sign', url);
            pad.clear();
            break;
          }
          case 'sign-clear': pad.clear(); break;

          case 'sign-upload':
          case 'stamp-upload': {
            const kind = act.startsWith('sign') ? 'sign' : 'stamp';
            const url = await pickImage();
            if (url) store(kind, url);
            break;
          }

          case 'stamp-make': {
            const name = await askName();
            if (!name) return;
            store('stamp', makeNameStamp(name));
            break;
          }

          case 'sign-delete':
          case 'stamp-delete': {
            const kind = act.startsWith('sign') ? 'sign' : 'stamp';
            if (!(await confirmDialog('저장된 것을 지울까요?', { okText: '삭제', danger: true }))) return;
            setMyStamp(kind, null);
            drawCurrent(kind);
            break;
          }
          default: break;
        }
      });
    },
  });

  pad?.destroy();
  return saved;
}

async function pickImage() {
  const file = await pickFile('image/png,image/jpeg');
  if (!file) return null;
  if (file.size > MAX_IMAGE_BYTES) {
    toast(`이미지는 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 이하만 쓸 수 있습니다.`, 'err');
    return null;
  }
  return fileToDataUrl(file);
}

async function askName() {
  let value = null;
  await modal({
    title: '이름으로 도장 만들기',
    body: html`
      <div class="field">
        <label for="stamp-name">이름</label>
        <input id="stamp-name" class="input" data-field placeholder="예: 홍길동" maxlength="6">
      </div>
      <p class="hint">뒤 세 글자까지 원형 도장으로 만듭니다.</p>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>만들기</button>',
    onMount(body, close, dlg) {
      const f = $('[data-field]', body);
      f.focus();
      const go = () => {
        if (!f.value.trim()) return;
        value = f.value.trim();
        close('ok');
      };
      f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      $('[data-ok]', dlg).addEventListener('click', (e) => { e.preventDefault(); go(); });
    },
  });
  return value;
}
