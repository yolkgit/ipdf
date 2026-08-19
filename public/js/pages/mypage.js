/** 내 정보 — 서명·도장 등록, 비밀번호 변경, 대결(위임) 설정. */
import { api } from '../api.js';
import { $, $$, confirmDialog, esc, fileToDataUrl, fmtDate, html, raw, spinner, toast, toastError } from '../ui.js';
import { SignPad, makeNameStamp } from '../editor/signpad.js';
import { loadOrg, loadSession, me } from '../store.js';

export async function renderMypage(root, { signal }) {
  root.innerHTML = `<div class="page">${spinner()}</div>`;

  const [{ users }, delegations] = await Promise.all([
    loadOrg(),
    api.get('/api/me/delegations', { signal }),
  ]);
  const user = me();
  const stamp = Date.now(); // 캐시 무력화용

  root.innerHTML = html`
    <div class="page" style="max-width:860px">
      <div class="page__head"><h1>내 정보</h1></div>

      <div class="card">
        <div class="card__head">기본 정보</div>
        <div class="card__body">
          <dl class="side__meta" style="grid-template-columns:90px 1fr">
            <dt>사번</dt><dd>${user.emp_no}</dd>
            <dt>이름</dt><dd>${user.name}</dd>
            <dt>직급</dt><dd>${user.rank_title || '-'}</dd>
            <dt>권한</dt><dd>${user.role === 'admin' ? '관리자' : '일반'}</dd>
          </dl>
          <p class="hint" style="margin-top:10px">이름·부서·직급 변경은 관리자에게 요청하세요.</p>
          <button class="btn btn--sm" data-act="password" style="margin-top:10px">비밀번호 변경</button>
        </div>
      </div>

      <div class="card">
        <div class="card__head">
          도장 ㊞
          <div class="spacer"></div>
          <span class="hint">결재를 승인하면 이 도장이 결재란에 자동으로 찍힙니다.</span>
        </div>
        <div class="card__body">
          <div class="row" style="align-items:flex-start">
            <div style="flex:0 0 auto">
              <img class="signpad-preview" data-stamp-preview
                   src="${user.has_stamp ? `/api/users/${user.id}/stamp?t=${stamp}` : ''}"
                   alt="내 도장" style="${user.has_stamp ? '' : 'display:none'}">
              <p class="hint" data-stamp-empty style="${user.has_stamp ? 'display:none' : ''}">
                아직 등록된 도장이 없습니다.</p>
            </div>
            <div style="display:grid;gap:8px;align-content:start">
              <button class="btn btn--sm" data-act="stamp-upload">도장 이미지 올리기 (PNG/JPG)</button>
              <button class="btn btn--sm" data-act="stamp-generate">이름으로 도장 만들기</button>
              ${user.has_stamp ? raw('<button class="btn btn--sm btn--ghost" data-act="stamp-clear" style="color:var(--danger)">삭제</button>') : ''}
            </div>
          </div>
          <p class="hint" style="margin-top:12px">
            실제 인감을 흰 종이에 찍어 사진을 찍고, 배경을 지운 PNG를 올리면 가장 깔끔합니다.
            당장 도장 파일이 없으면 ‘이름으로 도장 만들기’로 임시 도장을 쓸 수 있습니다.
          </p>
        </div>
      </div>

      <div class="card">
        <div class="card__head">서명 ✒
          <div class="spacer"></div>
          <span class="hint">문서에 직접 서명을 넣을 때 씁니다.</span>
        </div>
        <div class="card__body">
          <div class="row" style="align-items:flex-start">
            <div style="flex:0 0 auto">
              <img class="signpad-preview" data-sign-preview
                   src="${user.has_sign ? `/api/users/${user.id}/sign?t=${stamp}` : ''}"
                   alt="내 서명" style="${user.has_sign ? '' : 'display:none'}">
              <p class="hint" data-sign-empty style="${user.has_sign ? 'display:none' : ''}">
                아직 등록된 서명이 없습니다.</p>
            </div>
            <div style="min-width:260px">
              <canvas class="signpad" data-signpad height="130" style="height:130px"></canvas>
              <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
                <button class="btn btn--sm" data-act="sign-save">이 서명 저장</button>
                <button class="btn btn--sm" data-act="sign-clear">지우고 다시</button>
                <button class="btn btn--sm" data-act="sign-upload">이미지로 올리기</button>
                ${user.has_sign ? raw('<button class="btn btn--sm btn--ghost" data-act="sign-delete" style="color:var(--danger)">삭제</button>') : ''}
              </div>
              <p class="hint" style="margin-top:6px">
                마우스·손가락으로 쓰세요. iPad에서는 Apple Pencil 필압이 반영됩니다.
              </p>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card__head">대결(위임) 설정
          <div class="spacer"></div>
          <button class="btn btn--sm" data-act="deleg-add">＋ 위임 추가</button>
        </div>
        <div class="card__body">
          <p class="hint" style="margin-top:0">
            휴가 등으로 자리를 비울 때, 정해진 기간 동안 다른 사람이 대신 결재할 수 있게 합니다.
            결재 기록에는 ‘대결’ 표시와 실제 처리자가 함께 남습니다.
          </p>
          <div data-delegations style="margin-top:12px">${raw(delegationsHtml(delegations))}</div>
        </div>
      </div>
    </div>`;

  const pad = new SignPad($('[data-signpad]', root));
  wire(root, pad, users);
}

function delegationsHtml({ mine, toMe }) {
  const today = new Date().toISOString().slice(0, 10);
  const active = (d) => d.start_date <= today && today <= d.end_date;

  const mineHtml = mine.length
    ? html`<table class="table"><thead><tr>
        <th>대결자</th><th>기간</th><th>사유</th><th></th></tr></thead><tbody>
        ${raw(mine.map((d) => html`<tr>
          <td>${d.delegate_name} ${d.delegate_rank ?? ''}
            ${active(d) ? raw('<span class="tag tag--approved">진행중</span>') : ''}</td>
          <td class="nowrap">${d.start_date} ~ ${d.end_date}</td>
          <td>${d.reason || '-'}</td>
          <td><button class="btn btn--sm btn--ghost" data-deleg-del="${d.id}" style="color:var(--danger)">해제</button></td>
        </tr>`).join(''))}</tbody></table>`
    : '<p class="hint">설정한 위임이 없습니다.</p>';

  const toMeHtml = toMe.length
    ? html`<h4 style="margin:16px 0 6px;font-size:13px">나에게 위임된 결재</h4>
        ${raw(toMe.map((d) => html`<p style="font-size:13px;margin:3px 0">
          ${d.owner_name} ${d.owner_rank ?? ''} — ${d.start_date} ~ ${d.end_date}
          ${active(d) ? raw('<span class="tag tag--approved">진행중</span>') : ''}
        </p>`).join(''))}`
    : '';

  return mineHtml + toMeHtml;
}

function wire(root, pad, users) {
  const refresh = async () => {
    await loadSession();
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };

  const setPreview = (kind, dataUrl) => {
    const img = $(`[data-${kind}-preview]`, root);
    const empty = $(`[data-${kind}-empty]`, root);
    img.src = dataUrl;
    img.style.display = '';
    if (empty) empty.style.display = 'none';
  };

  root.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const delegDel = e.target.closest('[data-deleg-del]')?.dataset.delegDel;

    try {
      if (delegDel) {
        if (!(await confirmDialog('이 위임을 해제할까요?', { okText: '해제', danger: true }))) return;
        await api.del(`/api/me/delegations/${delegDel}`);
        toast('해제했습니다.', 'ok');
        return refresh();
      }

      switch (act) {
        case 'sign-save': {
          const dataUrl = pad.toDataUrl();
          if (!dataUrl) return toast('먼저 서명을 그려 주세요.', 'err');
          await api.put('/api/me/sign', { dataUrl });
          setPreview('sign', dataUrl);
          pad.clear();
          toast('서명을 저장했습니다.', 'ok');
          return refresh();
        }
        case 'sign-clear': pad.clear(); break;

        case 'sign-upload': {
          const dataUrl = await pickImage();
          if (!dataUrl) return;
          await api.put('/api/me/sign', { dataUrl });
          setPreview('sign', dataUrl);
          toast('서명을 저장했습니다.', 'ok');
          return refresh();
        }
        case 'sign-delete': {
          if (!(await confirmDialog('등록된 서명을 지울까요?', { okText: '삭제', danger: true }))) return;
          await api.del('/api/me/sign');
          toast('삭제했습니다.', 'ok');
          return refresh();
        }

        case 'stamp-upload': {
          const dataUrl = await pickImage();
          if (!dataUrl) return;
          await api.put('/api/me/stamp', { dataUrl });
          setPreview('stamp', dataUrl);
          toast('도장을 저장했습니다.', 'ok');
          return refresh();
        }
        case 'stamp-generate': {
          const dataUrl = makeNameStamp(me().name);
          const ok = await confirmDialog(
            '이름으로 임시 도장을 만듭니다.\n실제 인감 이미지가 생기면 언제든 교체할 수 있습니다.',
            { okText: '만들기' },
          );
          if (!ok) return;
          await api.put('/api/me/stamp', { dataUrl });
          setPreview('stamp', dataUrl);
          toast('도장을 만들었습니다.', 'ok');
          return refresh();
        }
        case 'stamp-clear': {
          if (!(await confirmDialog('등록된 도장을 지울까요?', { okText: '삭제', danger: true }))) return;
          await api.del('/api/me/stamp');
          toast('삭제했습니다.', 'ok');
          return refresh();
        }

        case 'password': await changePassword(); break;
        case 'deleg-add': if (await addDelegation(users)) return refresh(); break;
        default: break;
      }
    } catch (err) {
      toastError(err);
    }
  });
}

async function pickImage() {
  const file = await new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return null;
  if (file.size > 2 * 1024 * 1024) {
    toast('이미지는 2MB 이하만 올릴 수 있습니다.', 'err');
    return null;
  }
  return fileToDataUrl(file);
}

async function changePassword() {
  const { modal } = await import('../ui.js');
  await modal({
    title: '비밀번호 변경',
    body: html`
      <div class="field"><label>현재 비밀번호</label><input type="password" data-cur autocomplete="current-password"></div>
      <div class="field"><label>새 비밀번호 (8자 이상)</label><input type="password" data-next autocomplete="new-password"></div>
      <div class="field"><label>새 비밀번호 확인</label><input type="password" data-conf autocomplete="new-password"></div>
      <p style="color:var(--danger);min-height:18px;margin:0" data-err></p>
      <p class="hint">변경하면 다른 기기의 로그인은 모두 해제됩니다.</p>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>변경</button>',
    onMount(body, close, dlg) {
      $('[data-ok]', dlg).addEventListener('click', async (e) => {
        e.preventDefault();
        const next = $('[data-next]', body).value;
        const errEl = $('[data-err]', body);
        if (next.length < 8) return (errEl.textContent = '새 비밀번호는 8자 이상이어야 합니다.');
        if (next !== $('[data-conf]', body).value) return (errEl.textContent = '새 비밀번호가 서로 다릅니다.');
        try {
          await api.post('/api/auth/password', { current: $('[data-cur]', body).value, next });
          toast('비밀번호를 변경했습니다.', 'ok');
          close('ok');
        } catch (err) { errEl.textContent = err.message; }
      });
    },
  });
}

async function addDelegation(users) {
  const { modal } = await import('../ui.js');
  const today = new Date().toISOString().slice(0, 10);
  let saved = false;

  await modal({
    title: '대결(위임) 추가',
    body: html`
      <div class="field">
        <label>대신 결재할 사람</label>
        <select data-who>
          ${raw(users.filter((u) => u.id !== me().id)
            .map((u) => `<option value="${u.id}">${esc(`${u.name} ${u.rank_title ?? ''} (${u.dept_name ?? '-'})`)}</option>`)
            .join(''))}
        </select>
      </div>
      <div class="row">
        <div class="field"><label>시작일</label><input type="date" data-start value="${today}"></div>
        <div class="field"><label>종료일</label><input type="date" data-end value="${today}"></div>
      </div>
      <div class="field"><label>사유 (선택)</label><input data-reason placeholder="예: 하계휴가"></div>
      <p style="color:var(--danger);min-height:18px;margin:0" data-err></p>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>추가</button>',
    onMount(body, close, dlg) {
      $('[data-ok]', dlg).addEventListener('click', async (e) => {
        e.preventDefault();
        try {
          await api.post('/api/me/delegations', {
            delegateId: Number($('[data-who]', body).value),
            startDate: $('[data-start]', body).value,
            endDate: $('[data-end]', body).value,
            reason: $('[data-reason]', body).value,
          });
          saved = true;
          toast('위임을 추가했습니다.', 'ok');
          close('ok');
        } catch (err) { $('[data-err]', body).textContent = err.message; }
      });
    },
  });
  return saved;
}
