/**
 * 프로그램으로 설치하기.
 *
 * 브라우저는 설치 조건이 갖춰지면 beforeinstallprompt 를 한 번 보내 준다.
 * 그 신호를 잡아 두었다가 앱 안의 단추로 설치창을 띄운다.
 * (주소창 구석의 작은 아이콘을 찾아 누르게 하는 것보다 훨씬 눈에 띈다)
 *
 * 설치해야 Windows 가 이 앱을 PDF '연결 프로그램' 목록에 올려 준다.
 */
import { $, html, modal, raw, toast } from './ui.js';

let deferred = null; // 브라우저가 건네준 설치 신호

export const isInstalled = () =>
  matchMedia('(display-mode: standalone)').matches ||
  matchMedia('(display-mode: window-controls-overlay)').matches ||
  navigator.standalone === true;

export function wireInstall() {
  const btn = $('[data-act="install"]');
  if (!btn) return;

  /*
   * 설치 전이면 늘 보여 준다.
   * 설치 신호가 왔을 때만 보이게 하면, 전에 한 번 거절한 사용자에게는 단추가
   * 영영 안 나타나 막막해진다. 눌렀을 때 안 되면 이유를 알려 주는 편이 낫다.
   */
  const refresh = () => {
    btn.hidden = isInstalled();
    btn.classList.toggle('is-ready', !!deferred);
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // 브라우저 기본 안내를 막고 우리 단추로 대신한다
    deferred = e;
    refresh();
  });

  window.addEventListener('appinstalled', () => {
    deferred = null;
    refresh();
    showNextStep();
  });

  btn.addEventListener('click', async () => {
    if (!deferred) return showWhyNot();
    btn.disabled = true;
    try {
      deferred.prompt();
      const { outcome } = await deferred.userChoice;
      if (outcome === 'accepted') {
        deferred = null;
        refresh();
      }
    } catch {
      showWhyNot();
    } finally {
      btn.disabled = false;
    }
  });

  refresh();
}

/** 설치가 끝난 뒤 — 연결 프로그램 지정만 남았다 */
function showNextStep() {
  modal({
    title: '설치했습니다',
    width: 560,
    body: html`
      <p style="margin-top:0">이제 시작 메뉴에서 <b>PDF 편집기</b> 로 열 수 있습니다.</p>

      <p style="margin:16px 0 8px"><b>PDF를 더블클릭해서 바로 열려면</b> 한 번만 더 지정해 주세요.</p>
      <ol style="margin:0;padding-left:20px;line-height:2">
        <li>아무 PDF 파일에 <b>오른쪽 클릭</b></li>
        <li><b>연결 프로그램</b> → <b>다른 앱 선택</b></li>
        <li>목록에서 <b>PDF 편집기</b> 를 고르고<br>
            <b>[항상 이 앱을 사용]</b> 을 체크</li>
      </ol>

      <p class="hint" style="margin-top:16px;line-height:1.75">
        Windows 는 프로그램이 마음대로 연결 프로그램을 바꾸지 못하게 막아 두었습니다.
        그래서 이 마지막 단계만은 직접 눌러 주셔야 합니다.
      </p>`,
    footer: '<button class="btn btn--primary" data-close="ok">알겠습니다</button>',
  });
}

/** 설치 단추를 눌렀는데 브라우저가 안 받아 줄 때 — 왜 그런지 알려 준다 */
function showWhyNot() {
  const ua = navigator.userAgent;
  const isEdge = /Edg\//.test(ua);
  const isChrome = /Chrome\//.test(ua) && !isEdge;
  const supported = isEdge || isChrome;

  modal({
    title: '설치할 수 없습니다',
    width: 560,
    body: html`
      ${raw(supported
        ? `<p style="margin-top:0">이 브라우저는 설치를 지원하지만 지금은 설치창을 열 수 없습니다.
             아래 중 하나일 가능성이 큽니다.</p>
           <ul style="line-height:1.9;padding-left:20px">
             <li><b>이미 설치되어 있습니다.</b>
                 ${isEdge ? 'edge://apps' : 'chrome://apps'} 에서 확인해 보세요.</li>
             <li>전에 설치를 <b>거절</b>한 적이 있습니다. 잠시 뒤 다시 시도하거나,
                 주소창 오른쪽 끝의 설치 아이콘(⊞)을 눌러 주세요.</li>
             <li>시크릿 창에서는 설치할 수 없습니다.</li>
           </ul>`
        : `<p style="margin-top:0"><b>이 브라우저는 프로그램 설치를 지원하지 않습니다.</b></p>
           <p style="line-height:1.9">
             <b>Microsoft Edge</b> 나 <b>Google Chrome</b> 으로
             <code>http://localhost:3009</code> 에 접속한 뒤 다시 시도해 주세요.<br>
             Firefox 와 Safari 는 Windows 에서 앱 설치·파일 연결을 지원하지 않습니다.
           </p>`)}

      <p class="hint" style="margin-top:14px">
        설치하지 않아도 이 화면에서 PDF를 열어 쓰는 데는 아무 지장이 없습니다.
        설치는 <b>PDF 더블클릭으로 열기</b> 를 쓰고 싶을 때만 필요합니다.
      </p>`,
    footer: '<button class="btn" data-close="ok">닫기</button>',
  });
}

/** 도움말에서 부를 수 있게 (상태 확인용) */
export function installState() {
  if (isInstalled()) return '설치됨';
  if (deferred) return '설치 가능';
  return '설치 신호 없음';
}

export { toast };
