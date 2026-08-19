/**
 * 위변조 검증 — 로그인 없이 쓸 수 있다.
 * 받은 PDF를 올리면 SHA-256 을 서버 기록과 대조해 "우리가 발행한 그 문서 그대로인가"를 알려준다.
 */
import { api } from '../api.js';
import { $, fmtDate, fmtSize, html, raw } from '../ui.js';
import { me } from '../store.js';
import { STEP_STATUS_LABEL } from '../../shared/constants.mjs';

export async function renderVerify(root) {
  root.innerHTML = html`
    <div class="page" style="max-width:720px">
      <div class="page__head">
        <h1>문서 위변조 검증</h1>
        <div class="spacer"></div>
        ${me() ? '' : raw('<a class="btn" href="#/inbox">로그인</a>')}
      </div>
      <p class="page__sub">
        결재 완료된 PDF를 올리면, 우리 시스템이 발행한 원본 그대로인지 확인해 드립니다.
        파일이 한 글자라도 고쳐졌으면 바로 드러납니다.
      </p>

      <div class="card"><div class="card__body">
        <div class="dropzone" data-drop tabindex="0" role="button">
          <div style="font-size:34px;margin-bottom:8px">📄</div>
          <p style="margin:0;font-weight:600">여기에 PDF를 끌어다 놓거나 눌러서 고르세요</p>
          <p class="hint" style="margin:6px 0 0">파일은 검증에만 쓰이고 서버에 저장되지 않습니다.</p>
        </div>
        <div data-result></div>
      </div></div>

      <div class="card"><div class="card__body">
        <h3 style="font-size:14px;margin-bottom:8px">어떻게 확인하나요?</h3>
        <p class="hint" style="line-height:1.8;margin:0">
          결재가 끝나면 서버가 최종본 PDF를 만들면서 그 파일의 지문(SHA-256 해시)을 기록해 둡니다.
          해시는 파일 내용이 1바이트만 달라져도 완전히 다른 값이 되므로,
          올린 파일의 해시가 기록과 같으면 <b>내용이 전혀 바뀌지 않았다</b>는 뜻입니다.
        </p>
      </div></div>
    </div>`;

  const drop = $('[data-drop]', root);
  const result = $('[data-result]', root);

  const pick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf';
    input.onchange = () => input.files?.[0] && verify(input.files[0], result);
    input.click();
  };

  drop.addEventListener('click', pick);
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });

  for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add('is-over'); });
  }
  for (const type of ['dragleave', 'drop']) {
    drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.remove('is-over'); });
  }
  drop.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) verify(file, result);
  });
}

async function verify(file, target) {
  target.innerHTML = html`<div class="verify-result">
    <span class="spinner-inline"></span> ${file.name} (${fmtSize(file.size)}) 확인 중…</div>`;

  let res;
  try {
    res = await api.post('/api/verify', undefined, { raw: file });
  } catch (e) {
    target.innerHTML = html`<div class="verify-result is-invalid">
      <h3>확인하지 못했습니다</h3><p>${e.message}</p></div>`;
    return;
  }

  if (!res.valid) {
    target.innerHTML = html`
      <div class="verify-result is-invalid">
        <h3>⚠ 일치하는 문서가 없습니다</h3>
        <p>${res.message}</p>
        <p class="hash" style="margin-top:10px">올린 파일의 해시<br>${res.sha256}</p>
      </div>`;
    return;
  }

  const d = res.document;
  target.innerHTML = html`
    <div class="verify-result ${res.isFinal ? 'is-valid' : ''}">
      <h3>${res.isFinal ? '✅ 정상 문서입니다' : 'ℹ️ 결재 완료본이 아닙니다'}</h3>
      <p style="margin-top:0">${res.message}</p>

      <dl class="side__meta" style="grid-template-columns:82px 1fr;margin-top:14px">
        <dt>문서번호</dt><dd><b>${d.doc_no}</b></dd>
        <dt>제목</dt><dd>${d.title}</dd>
        <dt>기안자</dt><dd>${d.drafter}${d.dept ? ` · ${d.dept}` : ''}</dd>
        <dt>상태</dt><dd>${d.statusLabel}</dd>
        ${d.closed_at ? raw(html`<dt>결재완료</dt><dd>${fmtDate(d.closed_at)}</dd>`) : ''}
        <dt>발행일</dt><dd>${fmtDate(d.issued_at)}</dd>
        <dt>쪽수</dt><dd>${d.pages}쪽</dd>
      </dl>

      ${res.line.length ? raw(html`
        <h4 style="margin:16px 0 7px;font-size:13px">결재 이력</h4>
        ${raw(res.line.map((s) => html`
          <p style="margin:3px 0;font-size:13px">
            ${s.step}. <b>${s.name}</b> ${s.rank ?? ''}
            — ${STEP_STATUS_LABEL[s.status] ?? s.status}
            ${s.actedAt ? ` (${fmtDate(s.actedAt)})` : ''}
            ${s.onBehalfOf ? raw(html` <span class="tag tag--draft">${s.onBehalfOf} 대결</span>`) : ''}
          </p>`).join(''))}`) : ''}

      <p class="hash" style="margin-top:14px">SHA-256<br>${res.sha256}</p>
    </div>`;
}
