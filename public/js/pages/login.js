import { api } from '../api.js';
import { $, html, modal, toast } from '../ui.js';

export function renderLogin(root, onSuccess) {
  document.getElementById('login-screen')?.remove();

  const screen = document.createElement('div');
  screen.id = 'login-screen';
  screen.className = 'login';
  screen.innerHTML = html`
    <form class="login__card" autocomplete="on">
      <div class="login__brand">
        <div class="brand__mark">결</div>
        <h1>dhpdf 전자결재</h1>
        <p>PDF 문서를 보고, 표시하고, 결재까지</p>
      </div>

      <div class="field">
        <label for="empNo">사번</label>
        <input id="empNo" name="empNo" autocomplete="username" required autocapitalize="off" autocorrect="off" spellcheck="false">
      </div>
      <div class="field">
        <label for="password">비밀번호</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
      </div>

      <p class="login__err" data-err></p>
      <button class="btn btn--primary btn--lg btn--block" type="submit">로그인</button>

      <p class="login__hint">
        비밀번호를 모르면 관리자에게 문의하세요.<br>
        결재 문서의 위변조 확인은 로그인 없이 <a href="#/verify" style="color:var(--accent)">검증 페이지</a>에서 할 수 있습니다.
      </p>
    </form>`;

  root.appendChild(screen);

  const form = $('form', screen);
  const err = $('[data-err]', screen);
  const submit = $('button[type=submit]', form);
  $('#empNo', screen).focus();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    submit.disabled = true;
    submit.textContent = '확인 중…';

    const data = Object.fromEntries(new FormData(form));
    try {
      const res = await api.post('/api/auth/login', { empNo: data.empNo.trim(), password: data.password });
      screen.remove();
      await onSuccess(res.user);
      if (res.mustChangePassword) await forcePasswordChange();
    } catch (e2) {
      err.textContent = e2.message;
      $('#password', screen).select();
    } finally {
      submit.disabled = false;
      submit.textContent = '로그인';
    }
  });
}

/** 임시 비밀번호로 처음 들어온 사용자는 반드시 바꾸게 한다 */
async function forcePasswordChange() {
  let done = false;
  while (!done) {
    await modal({
      title: '비밀번호를 변경해 주세요',
      body: html`
        <p style="margin:0 0 14px;color:var(--text-2)">
          관리자가 만들어 준 임시 비밀번호입니다. 계속 쓰려면 새 비밀번호로 바꿔야 합니다.
        </p>
        <div class="field"><label>현재 비밀번호</label><input type="password" data-cur autocomplete="current-password"></div>
        <div class="field"><label>새 비밀번호 (8자 이상)</label><input type="password" data-next autocomplete="new-password"></div>
        <div class="field"><label>새 비밀번호 확인</label><input type="password" data-conf autocomplete="new-password"></div>
        <p style="color:var(--danger);min-height:18px;margin:0" data-err></p>`,
      footer: `<button class="btn btn--primary" data-ok>변경</button>`,
      onMount(body, close, dlg) {
        dlg.querySelector('[data-ok]').addEventListener('click', async (e) => {
          e.preventDefault();
          const cur = body.querySelector('[data-cur]').value;
          const next = body.querySelector('[data-next]').value;
          const conf = body.querySelector('[data-conf]').value;
          const errEl = body.querySelector('[data-err]');

          if (next.length < 8) return (errEl.textContent = '새 비밀번호는 8자 이상이어야 합니다.');
          if (next !== conf) return (errEl.textContent = '새 비밀번호가 서로 다릅니다.');

          try {
            await api.post('/api/auth/password', { current: cur, next });
            done = true;
            toast('비밀번호를 변경했습니다.', 'ok');
            close('ok');
          } catch (e2) {
            errEl.textContent = e2.message;
          }
        });
      },
    });
  }
}
