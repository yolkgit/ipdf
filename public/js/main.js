/** 앱 진입점 — 세션 확인, 해시 라우팅, 상단바/내비 연결. */
import { api } from './api.js';
import { $, $$, toast, toastError } from './ui.js';
import { loadSession, onChange, refreshStats, setUser, store } from './store.js';

import { renderLogin } from './pages/login.js';
import { renderDocList } from './pages/inbox.js';
import { renderDocView } from './pages/docview.js';
import { renderDraft } from './pages/draft.js';
import { renderOrg } from './pages/org.js';
import { renderAdmin } from './pages/admin.js';
import { renderMypage } from './pages/mypage.js';
import { renderVerify } from './pages/verify.js';

const BOXES = {
  inbox: { title: '받은 결재', desc: '지금 내가 처리해야 할 문서입니다.' },
  upcoming: { title: '결재 예정', desc: '앞 순번이 끝나면 내 차례가 오는 문서입니다.' },
  drafted: { title: '올린 결재', desc: '내가 기안한 문서입니다.' },
  referred: { title: '참조 문서', desc: '참조자로 지정되어 열람할 수 있는 문서입니다.' },
  done: { title: '완료 문서', desc: '결재가 끝나거나 반려된 문서입니다.' },
  all: { title: '전체 문서', desc: '' },
};

/** 로그인 없이도 볼 수 있는 화면 */
const PUBLIC_ROUTES = new Set(['verify']);

let currentAbort = null;

async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'inbox';
  const [name, ...rest] = hash.split('/');
  const view = $('[data-view]');

  // 이전 화면이 아직 로딩 중이면 취소한다
  currentAbort?.abort();
  currentAbort = new AbortController();
  const { signal } = currentAbort;

  if (!store.user && !PUBLIC_ROUTES.has(name)) {
    return showLogin();
  }

  $$('[data-route]').forEach((a) => a.classList.toggle('is-active', a.dataset.route === name));
  $('[data-nav]')?.classList.remove('is-open');
  view.scrollTop = 0;

  try {
    if (BOXES[name]) {
      await renderDocList(view, { box: name, ...BOXES[name], signal });
    } else if (name === 'doc' && rest[0]) {
      await renderDocView(view, { id: Number(rest[0]), signal });
    } else if (name === 'draft') {
      await renderDraft(view, { id: rest[0] === 'new' ? null : Number(rest[0]), signal });
    } else if (name === 'org') {
      await renderOrg(view, { signal });
    } else if (name === 'admin') {
      await renderAdmin(view, { signal });
    } else if (name === 'mypage') {
      await renderMypage(view, { signal });
    } else if (name === 'verify') {
      await renderVerify(view, { signal });
    } else {
      location.hash = '#/inbox';
      return;
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
    if (e.status === 401) return showLogin();
    view.innerHTML = `<div class="page"><div class="empty">
        <div class="empty__icon">⚠️</div>
        <p style="font-weight:600">화면을 불러오지 못했습니다.</p>
        <p>${e.message ?? ''}</p>
        <p><button class="btn" onclick="location.reload()">새로고침</button></p>
      </div></div>`;
    console.error(e);
  }

  refreshStats();
}

function showLogin() {
  $('#app').hidden = true;
  renderLogin(document.body, async (user) => {
    setUser(user);
    $('#app').hidden = false;
    await refreshStats();
    // 로그인 전에 보려던 화면이 있으면 그리로, 없으면 결재함으로
    if (!location.hash || location.hash === '#/login') location.hash = '#/inbox';
    else route();
  });
}

// ─────────────────────────────  상단바 / 내비  ─────────────────────────────

function wireChrome() {
  document.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;

    if (act === 'toggle-nav') $('[data-nav]').classList.toggle('is-open');

    if (act === 'refresh') {
      route();
      toast('새로고침했습니다.');
    }

    if (act === 'usermenu') {
      const pop = $('.usermenu__pop');
      pop.hidden = !pop.hidden;
      e.stopPropagation();
      return;
    }

    if (act === 'logout') {
      try {
        await api.post('/api/auth/logout');
      } catch { /* 이미 만료됐어도 화면은 로그인으로 보낸다 */ }
      setUser(null);
      location.hash = '#/inbox';
      showLogin();
    }

    // 바깥을 누르면 사용자 메뉴를 닫는다
    if (!e.target.closest('.usermenu')) $('.usermenu__pop').hidden = true;
    if (!e.target.closest('.nav') && !e.target.closest('[data-act="toggle-nav"]')) {
      $('[data-nav]')?.classList.remove('is-open');
    }
  });

  $('[data-act="search"]').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = new FormData(e.target).get('q')?.trim();
    location.hash = q ? `#/all?q=${encodeURIComponent(q)}` : '#/inbox';
  });
}

/** 상태가 바뀔 때마다 이름과 뱃지를 다시 칠한다 */
onChange((s) => {
  const nameEl = $('[data-bind="user-name"]');
  if (nameEl && s.user) {
    nameEl.textContent = s.user.rank_title ? `${s.user.name} ${s.user.rank_title}` : s.user.name;
  }
  $$('[data-admin-only]').forEach((n) => { n.hidden = s.user?.role !== 'admin'; });

  for (const [key, count] of Object.entries(s.stats ?? {})) {
    const badge = $(`[data-badge="${key}"]`);
    if (!badge) continue;
    badge.textContent = count > 99 ? '99+' : count;
    badge.classList.toggle('is-on', count > 0);
  }

  // 홈 화면 아이콘 뱃지 (지원 브라우저에서만)
  const unread = s.stats?.inbox ?? 0;
  if (navigator.setAppBadge) {
    unread > 0 ? navigator.setAppBadge(unread).catch(() => {}) : navigator.clearAppBadge?.().catch(() => {});
  }
});

// ─────────────────────────────  기동  ─────────────────────────────

async function boot() {
  wireChrome();
  window.addEventListener('hashchange', route);

  try {
    await loadSession();
  } catch (e) {
    console.warn('세션 확인 실패', e);
  }

  $('#boot').remove();

  if (store.user) {
    $('#app').hidden = false;
    await refreshStats();
    await route();
  } else if (location.hash.startsWith('#/verify')) {
    $('#app').hidden = false;
    await route();
  } else {
    showLogin();
  }

  // 결재 대기 건수는 주기적으로 갱신 (탭이 보일 때만)
  setInterval(() => { if (!document.hidden && store.user) refreshStats(); }, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshStats(); });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

window.addEventListener('unhandledrejection', (e) => {
  if (e.reason?.name === 'AbortError') return e.preventDefault();
  console.error('처리되지 않은 오류', e.reason);
  toastError(e.reason);
});

boot();
