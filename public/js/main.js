/**
 * iPDF — PDF 뷰어·편집기.
 *
 * 앱 전체가 브라우저 안에서 돈다. 연 PDF는 어디로도 전송되지 않는다.
 */
import { $, $$, confirmDialog, emptyState, fmtSize, html, modal, raw, toast, toastError } from './ui.js';
import * as files from './files.js';
import { History } from './history.js';
import { warmUp } from './fontsubset.js';
import { PdfViewer } from './viewer/pdfviewer.js';
import { AnnotationEditor } from './editor/overlay.js';
import { toolbarHtml, wireToolbar } from './editor/tools.js';
import { TextEditMode } from './editor/textedit.js';
import { buildPdf, readDocumentInfo } from './editor/export.js';
import { collectValues, fieldsHtml, fillFields, readFields } from './editor/forms.js';
import {
  deletePages, duplicatePages, extractPages, insertBlankPage, mergePdf, movePage,
  pdfFromImages, reorderPages, rotatePages,
} from './editor/pages.js';
import { PagePanel, orderAfterMove } from './pagepanel.js';
import { chooseStamp, openStampSettings } from './stamps.js';
import { migrateLegacy, ptToMm } from './stamplib.js';
import { wireInstall } from './install.js';
import { ANNOT_LABEL } from './constants.js';

/** 지금 편집 중인 문서 */
const doc = {
  bytes: null, // 원본 PDF (표시는 아직 굽지 않은 상태)
  handle: null, // File System Access 핸들 (있으면 덮어쓰기 가능)
  name: '',
  size: 0,
  savedState: null, // 마지막으로 저장한 시점의 상태 — 변경 여부를 여기에 견줘 판단한다
};

let viewer = null;
let editor = null;
let textEdit = null;
let toolbar = null;
let history = null;
let pagePanel = null;

// ─────────────────────────────  시작  ─────────────────────────────

async function boot() {
  $('#boot')?.remove();
  wireChrome();
  wireShortcuts();
  await migrateLegacy(); // 예전 방식으로 하나씩 저장해 둔 서명·도장을 보관함으로 옮긴다
  await showWelcome();
  warmUp(); // 한글 폰트를 미리 받아둔다 (저장할 때 기다리지 않도록)

  wireFileHandler();
  wireInstall();

  /*
   * 서비스워커를 깔아 두면 앱 파일이 브라우저에 남아, 서버가 꺼져 있어도 열린다.
   * localhost 도 보안 컨텍스트라 https 와 똑같이 동작한다
   * (여기서 protocol 만 보고 https 를 따지면 localhost 가 빠져 오프라인이 안 된다).
   */
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('오프라인 준비 실패:', e));
  }
}

/**
 * 바탕화면에서 PDF를 더블클릭해 이 앱으로 열었을 때.
 *
 * 앱으로 설치하면(Edge·Chrome 주소창의 설치 단추) Windows 의 '연결 프로그램' 목록에 올라가고,
 * 그때 넘어오는 파일을 여기서 받는다. 파일 핸들이 통째로 오기 때문에
 * 고친 뒤 Ctrl+S 로 그 파일에 바로 덮어쓸 수 있다.
 */
function wireFileHandler() {
  if (!('launchQueue' in window) || !('files' in (window.LaunchParams?.prototype ?? {}))) return;

  window.launchQueue.setConsumer(async (params) => {
    const handle = params?.files?.[0];
    if (!handle) return;
    try {
      const file = await handle.getFile();
      await loadDocument({ handle, file, bytes: new Uint8Array(await file.arrayBuffer()) });
    } catch (e) {
      toastError(e);
    }
  });
}

// ─────────────────────────────  시작 화면  ─────────────────────────────

async function showWelcome() {
  const recent = await files.recentFiles();

  $('[data-stage-wrap]').innerHTML = html`
    <div class="welcome">
      <img class="welcome__mark" src="/icons/icon-192.png" alt="">
      <h1>iPDF</h1>
      <p class="welcome__sub">PDF를 열어 표시하고, 고치고, 저장합니다.<br>
        파일은 이 컴퓨터를 떠나지 않습니다.</p>

      <div class="welcome__actions">
        <button class="btn btn--primary btn--lg" data-act="open">📂 PDF 열기</button>
        <button class="btn btn--lg" data-act="new-from-images">🖼 사진으로 PDF 만들기</button>
      </div>

      ${files.canOverwrite ? '' : raw(html`<p class="welcome__note">
        이 브라우저는 파일 덮어쓰기를 지원하지 않아 <b>저장할 때 새 파일로 내려받습니다</b>.
        Windows에서는 Edge나 Chrome을 쓰면 원본에 바로 저장됩니다.</p>`)}

      ${recent.length ? raw(html`
        <div class="welcome__recent">
          <h2>최근 파일</h2>
          ${raw(recent.map((r) => html`
            <button class="recent" data-recent="${r.key}">
              <span class="recent__name">${r.name}</span>
              <span class="recent__meta">${fmtSize(r.size)}</span>
              <span class="recent__x" data-forget="${r.key}" title="목록에서 지우기">✕</span>
            </button>`).join(''))}
        </div>`) : ''}

      <div class="welcome__drop" data-drop>여기로 PDF를 끌어다 놓아도 됩니다</div>
    </div>`;

  const stage = $('.welcome', $('[data-stage-wrap]'));
  stage.addEventListener('click', async (e) => {
    const forget = e.target.closest('[data-forget]')?.dataset.forget;
    if (forget) {
      e.stopPropagation();
      await files.forgetFile(forget);
      return showWelcome();
    }
    const key = e.target.closest('[data-recent]')?.dataset.recent;
    if (key) {
      const item = (await files.recentFiles()).find((r) => r.key === key);
      if (!item) return;
      try {
        const opened = await files.reopenRecent(item);
        if (!opened) return toast('파일에 접근할 권한을 얻지 못했습니다.', 'err');
        await loadDocument(opened);
      } catch (err) {
        toastError(err);
        showWelcome();
      }
    }
  });
}

// ─────────────────────────────  문서 열기  ─────────────────────────────

async function openFile() {
  try {
    const opened = await files.openPdf();
    if (opened) await loadDocument(opened);
  } catch (e) {
    toastError(e);
  }
}

async function loadDocument({ handle, file, bytes }) {
  if (!(await confirmDiscard())) return;

  // 확장자만 믿지 않는다. %PDF- 는 파일 앞부분에 있어야 한다.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  if (!head.includes('%PDF-')) {
    toast(`${file.name} 은(는) PDF 파일이 아닙니다.`, 'err');
    return;
  }

  doc.bytes = bytes;
  doc.handle = handle;
  doc.name = file.name;
  doc.size = file.size;
  doc.savedState = null; // mountEditor 에서 첫 상태를 잡는다

  await mountEditor();
  await files.rememberFile({ handle, name: file.name, size: file.size });
  toast(`${file.name} 열었습니다.`);
}

async function mountEditor() {
  viewer?.destroy();
  editor?.destroy();

  $('[data-stage-wrap]').innerHTML = `
    <div class="docarea">
      <aside class="thumbs" data-thumbs></aside>
      <div class="stage" data-stage></div>
    </div>`;
  $('[data-toolbar-slot]').innerHTML = toolbarHtml();
  // ⚠ data-editor-only 는 여러 곳에 있다. $ 로 첫 하나만 켜면
  // 상태 막대(확대축소·쪽수)가 통째로 숨은 채로 남는다.
  $$('[data-editor-only]').forEach((n) => { n.hidden = false; });

  const stage = $('[data-stage]');
  viewer = new PdfViewer(stage, {
    onPageChange: updateStatus,
    onScaleChange: updateStatus,
    onRendered: () => editor?.renderAll(),
    // 썸네일이 한 장 그려질 때마다 그 쪽의 표시도 얹는다
    onThumbRendered: () => editor?.renderThumbs(),
  });

  // 쪽 패널이 썸네일 목록을 감싸고, 뷰어는 그 안에 그린다
  pagePanel?.destroy();
  pagePanel = new PagePanel($('[data-thumbs]'), viewer, handlePageAction);
  viewer.thumbsEl = pagePanel.listEl;

  // pdf.js 는 넘긴 버퍼를 가져가 버리므로 복사본을 준다
  await viewer.load(doc.bytes.slice());
  pagePanel.refresh(); // 쪽수를 알게 됐으니 머리말을 다시 그린다

  editor = new AnnotationEditor(viewer, { onChange: () => onEdit() });
  editor.onError = (m) => toast(m, 'err');
  editor.onSelect = () => updateStatus(); // 고른 표시의 크기를 상태 막대에 보여 준다
  // 고르지 않은 채로 찍으려 하면 고르는 창을 띄운다
  editor.onNeedStamp = async (kind) => {
    const item = await chooseStamp(kind);
    if (item) {
      editor.armStamp(item);
      editor.setTool(kind === 'sign' ? 'sign' : 'stamp');
      toast(`‘${item.name}’ — 문서를 눌러 찍으세요.`);
    }
  };

  textEdit = new TextEditMode(viewer, editor);

  // 상태에는 주석과 PDF 바이트가 함께 들어간다 — 페이지를 지운 것도 되돌릴 수 있게.
  // 바이트는 복사하지 않고 참조만 담는다 (history.js 주석 참고).
  history = new History({
    snapshot: () => ({ items: structuredClone(editor.items), bytes: doc.bytes }),
    isSame: (a, b) => a.bytes === b.bytes && JSON.stringify(a.items) === JSON.stringify(b.items),
    restore: async (state) => {
      if (state.bytes !== doc.bytes) {
        doc.bytes = state.bytes;
        await viewer.load(state.bytes.slice());
        pagePanel?.clearSelection();
      }
      editor.setAnnotations(state.items);
      editor.renderThumbs(); // 되돌린 결과가 쪽 미리보기에도 반영되도록
      updateStatus();
    },
  });
  history.onChange = updateStatus;
  doc.savedState = history.current;

  toolbar = wireToolbar(document, editor, viewer, {
    textedit: toggleTextEdit,
    formfill: openFormFill,
    chooseStamp, // 서명·도장 버튼을 누르면 무엇을 찍을지 먼저 고른다
    'clear-page': () => {
      const n = editor.clearPage(viewer.currentPage);
      toast(n ? `${viewer.currentPage}쪽에서 ${n}개를 지웠습니다.` : '지울 표시가 없습니다.');
    },
  });

  // 창 크기가 바뀌면 '너비 맞춤'을 다시 계산한다
  const ro = new ResizeObserver(debounce(() => {
    if (typeof viewer.zoomMode === 'string') viewer.layout().then(() => editor.renderAll());
  }, 200));
  ro.observe(stage);

  updateStatus();
}

/** 편집이 일어날 때마다 — 실행취소에 기록하고 상태를 갱신한다 */
function onEdit() {
  history?.commit();
  editor?.renderThumbs(); // 쪽 미리보기에도 바로 반영
  updateStatus();
}

// ─────────────────────────────  저장  ─────────────────────────────

/** 마지막으로 저장한 뒤로 무언가 바뀌었는가 (주석이든 페이지 구조든) */
const isDirty = () =>
  !!doc.bytes && !!history && !!doc.savedState && !history.isSame(history.current, doc.savedState);

async function save({ asNew = false } = {}) {
  if (!doc.bytes) return;

  const overwriting = !asNew && doc.handle;
  if (overwriting && editor.count > 0 && !save._warned) {
    const ok = await confirmDialog(
      `표시 ${editor.count}개를 PDF에 실제로 그려 넣어 원본 파일에 덮어씁니다.\n` +
      `저장한 뒤에는 이 표시들을 다시 편집할 수 없습니다.\n\n계속할까요?`,
      { okText: '덮어쓰기', danger: true, title: '원본에 저장' },
    );
    if (!ok) return;
    save._warned = true; // 같은 문서에서는 한 번만 묻는다
  }

  const status = $('[data-status-msg]');
  const setStep = (s) => { status.textContent = s; };
  setStep('저장 준비 중…');

  try {
    const bytes = await buildPdf(doc.bytes, editor.toPayload(), { onProgress: setStep });

    if (overwriting) {
      const done = await files.saveToHandle(doc.handle, bytes);
      if (!done) return toast('저장 권한을 얻지 못했습니다.', 'err');
    } else {
      const handle = await files.saveAs(bytes, suggestedName());
      if (handle) {
        doc.handle = handle;
        doc.name = handle.name;
        await files.rememberFile({ handle, name: handle.name, size: bytes.length });
      } else if (files.canOverwrite) {
        return; // 사용자가 취소
      }
    }

    // 저장한 결과가 곧 새 원본이 된다 — 표시는 이미 구워졌으므로 비운다
    doc.bytes = bytes;
    doc.size = bytes.length;
    editor.setAnnotations([]);
    history.reset();
    doc.savedState = history.current;
    save._warned = false;

    await viewer.load(bytes.slice());
    editor.renderAll();
    pagePanel?.refresh();

    toast('저장했습니다.', 'ok');
  } catch (e) {
    toastError(e);
  } finally {
    updateStatus();
  }
}

function suggestedName() {
  const base = doc.name.replace(/\.pdf$/i, '');
  return doc.handle ? doc.name : `${base}_수정.pdf`;
}

/** 저장하지 않은 편집이 있으면 물어본다 */
async function confirmDiscard() {
  if (!isDirty()) return true;
  return confirmDialog(
    `저장하지 않은 표시 ${editor.count}개가 있습니다.\n버리고 계속할까요?`,
    { okText: '버리기', danger: true, title: '저장하지 않은 변경' },
  );
}

// ─────────────────────────────  페이지 조작  ─────────────────────────────

async function pageMenu() {
  const total = viewer.pageCount;
  const cur = viewer.currentPage;

  const choice = await modal({
    title: `페이지 — 전체 ${total}쪽`,
    body: html`
      <div class="actbar">
        <button class="btn btn--block" data-close="rot-all">전체 페이지 오른쪽으로 90° 돌리기</button>
        <button class="btn btn--block" data-close="blank">${cur}쪽 뒤에 빈 페이지 넣기</button>
        <hr>
        <button class="btn btn--block" data-close="merge">다른 PDF 뒤에 붙이기</button>
        <button class="btn btn--block" data-close="images">사진 · 스캔 이미지 추가</button>
      </div>
      <p class="hint" style="margin-top:14px;line-height:1.8">
        <b>낱장 작업은 왼쪽 쪽 미리보기에서 하세요.</b><br>
        · 클릭해서 고르고, Ctrl(⌘)+클릭으로 여러 장, Shift+클릭으로 범위 선택<br>
        · 끌어다 놓아 순서 바꾸기<br>
        · 고른 뒤 위쪽 단추로 회전 · 복제 · 추출 · 삭제
      </p>`,
    footer: '<button class="btn" data-close="cancel">닫기</button>',
  });
  if (!choice || choice === 'cancel') return;

  try {
    let result;
    switch (choice) {
      case 'rot-all':
        result = await rotatePages(doc.bytes, Array.from({ length: total }, (_, i) => i + 1), 90);
        break;

      case 'blank':
        result = await insertBlankPage(doc.bytes, cur);
        toast('빈 페이지를 넣었습니다.');
        break;

      case 'merge': {
        const file = await files.pickFile('application/pdf');
        if (!file) return;
        result = await mergePdf(doc.bytes, new Uint8Array(await file.arrayBuffer()));
        toast(`${result.added}쪽을 붙였습니다.`);
        break;
      }

      case 'images': {
        const picked = await files.pickFile('image/png,image/jpeg', true);
        if (!picked?.length) return;
        result = await mergePdf(doc.bytes, await pdfFromImages(picked));
        break;
      }
      default: return;
    }

    await applyPdfChange(result);
  } catch (e) {
    toastError(e);
  }
}

/**
 * 인쇄.
 *
 * 화면을 그대로 찍어 내보내면 세 가지가 어긋난다 — 해상도가 화면 배율에 묶이고,
 * 용지 크기가 맞지 않고, 넣은 표시가 빠진다.
 * 그래서 저장할 때와 똑같은 PDF를 만들어 그걸 인쇄한다.
 * 페이지 크기가 PDF 안에 그대로 들어 있어 용지에 정확히 맞고, 도장·서명·수정도 함께 나온다.
 */
async function printDocument() {
  if (!doc.bytes) return;
  const status = $('[data-status-msg]');

  let url = null;
  try {
    const bytes = await buildPdf(doc.bytes, editor.toPayload(), {
      onProgress: (s) => { status.textContent = `인쇄 준비 — ${s}`; },
    });
    url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));

    // 보이지 않는 창에 PDF를 띄우고 그 창을 인쇄한다
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0;border:0';
    frame.src = url;
    document.body.appendChild(frame);

    const opened = await new Promise((resolve) => {
      // 늦게 도착한 load 가 인쇄를 한 번 더 부르지 않도록 한쪽만 이기게 한다
      let done = false;
      const settle = (v) => { if (done) return; done = true; resolve(v); };

      frame.addEventListener('load', () => {
        if (done) return;
        try {
          frame.contentWindow.focus();
          frame.contentWindow.print();
          settle(true);
        } catch {
          settle(false); // PDF 보기 창을 못 여는 브라우저가 있다
        }
      }, { once: true });

      setTimeout(() => settle(false), 8000); // 아예 안 뜨면 다른 길로
    });

    if (!opened) {
      // 새 탭으로 열어 주면 브라우저의 PDF 화면에서 인쇄할 수 있다
      window.open(url, '_blank');
      toast('새 탭에서 열었습니다. 그 화면에서 인쇄해 주세요.');
    }

    // 인쇄 대화상자가 떠 있는 동안 없애면 안 되므로 넉넉히 두었다 치운다
    setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
    }, 120_000);
  } catch (e) {
    if (url) URL.revokeObjectURL(url);
    toastError(e);
  } finally {
    updateStatus();
  }
}

/** 쪽 패널에서 고른 페이지에 대한 작업 */
async function handlePageAction(action, pages, extra = {}) {
  if (!doc.bytes || !pages.length) return;
  const total = viewer.pageCount;

  try {
    switch (action) {
      case 'rot-left':
      case 'rot-right':
        await applyPdfChange(await rotatePages(doc.bytes, pages, action === 'rot-left' ? -90 : 90));
        break;

      case 'duplicate':
        await applyPdfChange(await duplicatePages(doc.bytes, pages));
        toast(`${pages.length}장을 복제했습니다.`);
        break;

      case 'delete': {
        if (pages.length >= total) return toast('모든 페이지를 지울 수는 없습니다.', 'err');
        const ok = await confirmDialog(
          `${pages.length}장(${summarize(pages)})을 삭제할까요?\n이 페이지에 넣은 표시도 함께 사라집니다.`,
          { okText: '삭제', danger: true },
        );
        if (!ok) return;
        await applyPdfChange(await deletePages(doc.bytes, pages));
        break;
      }

      case 'extract': {
        const bytes = await extractPages(doc.bytes, pages);
        await files.downloadBlob(new Blob([bytes], { type: 'application/pdf' }),
          `${doc.name.replace(/\.pdf$/i, '')}_${summarize(pages)}.pdf`);
        toast(`${pages.length}장을 뽑아냈습니다.`);
        return; // 원본은 그대로
      }

      case 'reorder': {
        const order = orderAfterMove(total, pages, extra.insertAt);
        // 순서가 그대로면 굳이 다시 쓰지 않는다
        if (order.every((n, i) => n === i + 1)) return;
        await applyPdfChange(await reorderPages(doc.bytes, order));
        break;
      }

      case 'insert-blank':
        await applyPdfChange(await insertBlankPage(doc.bytes, pages.at(-1)));
        toast('빈 페이지를 넣었습니다.');
        break;

      default:
        return;
    }
    pagePanel?.clearSelection();
  } catch (e) {
    toastError(e);
  }
}

/** [1,2,3,7] → "1-3, 7" */
function summarize(pages) {
  const out = [];
  let start = pages[0];
  let prev = pages[0];
  for (const n of pages.slice(1).concat(Infinity)) {
    if (n === prev + 1) { prev = n; continue; }
    out.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = prev = n;
  }
  return out.join(', ');
}

/** 페이지 구조가 바뀐 PDF를 반영하고 주석 페이지 번호를 옮긴다 */
async function applyPdfChange({ bytes, pageMap }) {
  doc.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dropped = editor.remapPages(pageMap);
  await viewer.load(doc.bytes.slice());
  editor.renderAll();
  pagePanel?.refresh();
  history.commit();
  updateStatus();
  if (dropped) toast(`삭제된 페이지의 표시 ${dropped}개도 함께 지웠습니다.`);
}

// ─────────────────────────────  양식 · 글자 고치기  ─────────────────────────────

async function openFormFill() {
  const fields = await readFields(doc.bytes);
  await modal({
    title: '양식 입력',
    width: 620,
    body: html`<div data-form>${raw(fieldsHtml(fields))}</div>
      ${fields.length ? raw('<p class="hint" style="margin-top:8px">저장하면 입력값이 PDF에 고정되어 이후에는 바뀌지 않습니다.</p>') : ''}`,
    footer: fields.length
      ? '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>적용</button>'
      : '<button class="btn" data-close="cancel">닫기</button>',
    onMount(body, close, dlg) {
      $('[data-ok]', dlg)?.addEventListener('click', async (e) => {
        e.preventDefault();
        try {
          const out = await fillFields(doc.bytes, collectValues($('[data-form]', body)), { flatten: true });
          if (out.warning) toast('입력값은 넣었지만 고정에는 실패했습니다.', 'err');
          close('ok');
          await applyPdfChange({ bytes: out.bytes, pageMap: identity(viewer.pageCount) });
          toast('양식을 채웠습니다.', 'ok');
        } catch (err) {
          toastError(err);
        }
      });
    },
  });
}

async function toggleTextEdit() {
  const on = await textEdit.toggle();
  $$('[data-act="textedit"]').forEach((b) => b.classList.toggle('is-active', on));
}

// ─────────────────────────────  화면 배선  ─────────────────────────────

function wireChrome() {
  document.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;

    try {
      switch (act) {
        case 'open': await openFile(); break;
        case 'save': await save(); break;
        case 'save-as': await save({ asNew: true }); break;
        case 'close': if (await confirmDiscard()) { resetDoc(); await showWelcome(); } break;
        case 'undo': await history?.undo(); break;
        case 'redo': await history?.redo(); break;
        case 'pages': await pageMenu(); break;
        case 'stamps': await openStampSettings(); break;
        case 'info': await showInfo(); break;
        case 'print': await printDocument(); break;
        case 'zoom-in': await viewer?.zoomBy(1.2).then(() => editor.renderAll()); break;
        case 'zoom-out': await viewer?.zoomBy(1 / 1.2).then(() => editor.renderAll()); break;
        case 'fit-width': await viewer?.setZoom('fit-width').then(() => editor.renderAll()); break;
        case 'fit-page': await viewer?.setZoom('fit-page').then(() => editor.renderAll()); break;
        case 'rotate-view': await viewer?.rotateView(90).then(() => editor.renderAll()); break;
        case 'prev-page': viewer?.step(-1); break;
        case 'next-page': viewer?.step(1); break;
        case 'find': await findInDoc(); break;
        case 'new-from-images': await newFromImages(); break;
        case 'toggle-thumbs': $('.docarea')?.classList.toggle('is-thumbs-hidden'); break;
        default: break;
      }
    } catch (err) {
      toastError(err);
    }
  });

  // 나열 방식 단추
  document.addEventListener('click', async (e) => {
    const mode = e.target.closest('[data-layout-mode]')?.dataset.layoutMode;
    if (!mode || !viewer) return;
    await viewer.setLayoutMode(mode);
    editor?.renderAll();
    updateStatus();
  });

  // 배율 고르기
  $('[data-zoom-select]').addEventListener('change', async (e) => {
    if (!viewer) return;
    const v = e.target.value;
    await viewer.setZoom(v === 'fit-width' || v === 'fit-page' ? v : Number(v));
    editor?.renderAll();
    updateStatus();
  });

  // 쪽 번호 직접 입력
  $('[data-page-input]').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !viewer) return;
    e.preventDefault();
    const n = Number(e.target.value.replace(/[^\d]/g, ''));
    if (n >= 1 && n <= viewer.pageCount) viewer.goToPage(n);
    else updateStatus(); // 잘못 적었으면 원래 번호로 되돌린다
    e.target.blur();
  });
  $('[data-page-input]').addEventListener('focus', (e) => e.target.select());

  // 창 밖에서 PDF를 끌어다 놓기
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      $('[data-drop]')?.classList.add('is-over');
    }
  });
  document.addEventListener('dragleave', () => $('[data-drop]')?.classList.remove('is-over'));
  document.addEventListener('drop', async (e) => {
    const file = [...(e.dataTransfer?.files ?? [])].find((f) => /\.pdf$/i.test(f.name));
    if (!file) return;
    e.preventDefault();
    $('[data-drop]')?.classList.remove('is-over');
    await loadDocument({ handle: null, file, bytes: new Uint8Array(await file.arrayBuffer()) });
  });

  window.addEventListener('beforeunload', (e) => {
    if (!isDirty()) return;
    e.preventDefault();
    e.returnValue = ''; // 브라우저 기본 경고를 띄운다
  });
}

function wireShortcuts() {
  // 쪽 넘기기 — 한 장씩 보기에서 특히 쓸모 있다
  document.addEventListener('keydown', (e) => {
    if (!viewer || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches('input, textarea, select') || e.target.isContentEditable) return;

    if (e.key === 'PageDown') { e.preventDefault(); viewer.step(1); }
    if (e.key === 'PageUp') { e.preventDefault(); viewer.step(-1); }
    if (e.key === 'Home') { e.preventDefault(); viewer.goToPage(1); }
    if (e.key === 'End') { e.preventDefault(); viewer.goToPage(viewer.pageCount); }
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const key = e.key.toLowerCase();

    const handlers = {
      o: () => openFile(),
      s: () => save({ asNew: e.shiftKey }),
      z: () => (e.shiftKey ? history?.redo() : history?.undo())?.catch(toastError),
      y: () => history?.redo()?.catch(toastError),
      f: () => findInDoc(),
      p: () => printDocument(),
      '=': () => viewer?.zoomBy(1.2).then(() => editor.renderAll()),
      '+': () => viewer?.zoomBy(1.2).then(() => editor.renderAll()),
      '-': () => viewer?.zoomBy(1 / 1.2).then(() => editor.renderAll()),
      '0': () => viewer?.setZoom('fit-width').then(() => editor.renderAll()),
    };

    if (handlers[key]) {
      e.preventDefault();
      handlers[key]();
    }
  });
}

async function findInDoc() {
  if (!viewer) return;
  const term = await promptText('문서에서 찾을 낱말', { placeholder: '예: 계약' });
  if (!term) return;

  const hits = await viewer.search(term);
  if (!hits.length) return toast(`‘${term}’ 을(를) 찾지 못했습니다.`, 'err');

  await modal({
    title: `‘${term}’ ${hits.length}건`,
    body: html`<div class="findlist">${raw(hits.slice(0, 100).map((h) => html`
      <button class="findlist__item" data-go="${h.page}">
        <b>${h.page}쪽</b> <span>…${h.snippet}…</span>
      </button>`).join(''))}</div>`,
    onMount(body, close) {
      body.addEventListener('click', (e) => {
        const go = e.target.closest('[data-go]')?.dataset.go;
        if (!go) return;
        viewer.goToPage(Number(go));
        close('go');
      });
    },
  });
}

async function newFromImages() {
  const picked = await files.pickFile('image/png,image/jpeg', true);
  if (!picked?.length) return;
  try {
    const bytes = await pdfFromImages(picked);
    await loadDocument({
      handle: null,
      file: { name: '새 문서.pdf', size: bytes.length },
      bytes: new Uint8Array(bytes),
    });
    toast(`사진 ${picked.length}장으로 PDF를 만들었습니다. ‘다른 이름으로 저장’으로 보관하세요.`);
  } catch (e) {
    toastError(e);
  }
}

async function showInfo() {
  const info = await readDocumentInfo(doc.bytes);
  await modal({
    title: '문서 정보',
    body: html`
      <dl class="infolist">
        <dt>파일</dt><dd>${doc.name}</dd>
        <dt>크기</dt><dd>${fmtSize(doc.size)}</dd>
        <dt>쪽수</dt><dd>${info.pageCount}쪽</dd>
        <dt>제목</dt><dd>${info.title || '—'}</dd>
        <dt>작성자</dt><dd>${info.author || '—'}</dd>
        <dt>만든 프로그램</dt><dd>${info.producer || '—'}</dd>
        <dt>만든 날짜</dt><dd>${info.creationDate || '—'}</dd>
        <dt>수정한 날짜</dt><dd>${info.modificationDate || '—'}</dd>
        <dt>넣은 표시</dt><dd>${editor?.count ?? 0}개 (저장하면 PDF에 그려집니다)</dd>
      </dl>`,
  });
}

// ─────────────────────────────  상태 표시  ─────────────────────────────

/** 고른 표시의 크기를 mm 로 알려 준다 — 손잡이로 끌 때 얼마나 커졌는지 보이게 */
function selectionInfo() {
  const a = editor?.items.find((x) => x.id === editor.selectedId);
  if (!a) return '';
  const w = ptToMm(Math.abs(a.w)).toFixed(0);
  const h = ptToMm(Math.abs(a.h)).toFixed(0);
  const label = a.data?.name || ANNOT_LABEL[a.type] || '표시';
  const turn = a.rotation ? ` · ${Math.round(a.rotation)}°` : '';
  return `${label} · ${w} × ${h}mm${turn}`;
}

function updateStatus() {
  const open = !!doc.bytes;
  $$('[data-editor-only]').forEach((n) => { n.hidden = !open; });

  $('[data-filename]').textContent = open ? doc.name : '';
  $('[data-dirty]').hidden = !isDirty();

  $('[data-act="undo"]').disabled = !history?.canUndo;
  $('[data-act="redo"]').disabled = !history?.canRedo;

  if (!open || !viewer) {
    $('[data-status-msg]').textContent = '';
    return;
  }

  const pageInput = $('[data-page-input]');
  if (document.activeElement !== pageInput) pageInput.value = viewer.currentPage;
  $('[data-pageinfo]').textContent = `/ ${viewer.pageCount}`;

  // 배율 고르개 — 딱 맞는 항목이 없으면 실제 % 를 보여 준다
  const zoomSel = $('[data-zoom-select]');
  const percent = `${Math.round(viewer.scale * 100)}%`;
  if (typeof viewer.zoomMode === 'string') {
    zoomSel.value = viewer.zoomMode;
  } else if ([...zoomSel.options].some((o) => o.value === String(viewer.zoomMode))) {
    zoomSel.value = String(viewer.zoomMode);
  } else {
    const custom = zoomSel.querySelector('option[value="custom"]');
    custom.textContent = percent;
    custom.hidden = false;
    zoomSel.value = 'custom';
  }
  zoomSel.title = `배율 ${percent}`;

  $$('[data-layout-mode]').forEach((b) =>
    b.classList.toggle('is-active', b.dataset.layoutMode === viewer.layoutMode));

  const selected = selectionInfo();
  $('[data-status-msg]').textContent = selected
    ? selected
    : editor?.count
      ? `표시 ${editor.count}개${isDirty() ? ' · 저장 안 됨' : ''}`
      : (files.canOverwrite ? '' : '이 브라우저에서는 저장 시 새 파일로 내려받습니다');
}

function resetDoc() {
  viewer?.destroy();
  editor?.destroy();
  pagePanel?.destroy();
  viewer = editor = textEdit = history = pagePanel = null;
  Object.assign(doc, { bytes: null, handle: null, name: '', size: 0, savedState: null });
  $$('[data-editor-only]').forEach((n) => { n.hidden = true; });
  $('[data-toolbar-slot]').innerHTML = '';
}

// ─────────────────────────────  작은 도우미  ─────────────────────────────

const identity = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, i + 1]));

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

async function promptText(label, { placeholder = '' } = {}) {
  let value = null;
  await modal({
    title: label,
    body: html`<input class="input" data-field placeholder="${placeholder}">`,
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

const promptNumber = async (label, initial) => {
  const v = await promptText(label, { placeholder: String(initial) });
  return v === null ? null : Number(v);
};

window.addEventListener('unhandledrejection', (e) => {
  if (e.reason?.name === 'AbortError') return e.preventDefault();
  console.error(e.reason);
  toastError(e.reason);
});

boot();
