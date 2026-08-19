/** 문서 상세 — 뷰어 + 편집기 + 결재선 + 처리 버튼. 이 앱의 중심 화면. */
import { api, saveFile } from '../api.js';
import { $, $$, confirmDialog, emptyState, esc, fmtDate, fmtSize, html, modal, promptDialog, raw, spinner, toast, toastError } from '../ui.js';
import { me, refreshStats } from '../store.js';
import { PdfViewer } from '../viewer/pdfviewer.js';
import { AnnotationEditor } from '../editor/overlay.js';
import { toolbarHtml, wireToolbar } from '../editor/tools.js';
import { TextEditMode } from '../editor/textedit.js';
import { deletePages, mergePdf, movePage, pdfFromImages, remapAnnotations, rotatePages } from '../editor/pages.js';
import { collectValues, fieldsHtml, fillFields, readFields } from '../editor/forms.js';
import { openLineBuilder } from './linebuilder.js';
import { DOC_STATUS_LABEL, STEP_KIND_LABEL, STEP_STATUS_LABEL } from '../../shared/constants.mjs';

let live = null; // 현재 화면의 뷰어/편집기 — 화면을 떠날 때 정리한다

export async function renderDocView(root, { id, signal }) {
  live?.destroy();
  live = null;

  root.innerHTML = `<div class="page">${spinner('문서를 여는 중…')}</div>`;

  const detail = await api.get(`/api/documents/${id}`, { signal });
  const { document: doc, drafter, files, line, pendingLine, permissions, myStep } = detail;

  const original = files.find((f) => f.kind === 'original');
  const finalFile = files.find((f) => f.kind === 'final');

  root.innerHTML = shell(detail, original, finalFile);

  const ctx = {
    id, doc, detail, original, finalFile,
    viewer: null, editor: null, textEdit: null, toolbar: null,
    dirty: false, saveTimer: null,
    destroy() {
      clearTimeout(this.saveTimer);
      this.editor?.destroy();
      this.viewer?.destroy();
    },
  };
  live = ctx;

  wireChrome(root, ctx);
  renderSide(root, ctx);

  if (!original) {
    $('[data-stage]', root).innerHTML = emptyState(
      '📎', 'PDF가 아직 없습니다.',
      permissions.editDraft ? '위의 ‘PDF 올리기’ 로 문서를 첨부하세요.' : '기안자가 문서를 올리면 여기에 표시됩니다.',
    );
    return;
  }

  await openPdf(root, ctx, signal);
}

// ─────────────────────────────  뼈대  ─────────────────────────────

function shell(detail, original, finalFile) {
  const { document: doc, permissions } = detail;
  const canEdit = permissions.editDraft;
  const canAnnotate = permissions.annotate;
  const user = me();

  return html`
    <div class="docview" data-docview data-pane="stage">
      <div class="docview__head">
        <div class="docview__bar">
          <button class="btn btn--sm btn--ghost" data-act="back">← 목록</button>
          <div class="docview__title">
            <span class="tag tag--${doc.status}">${DOC_STATUS_LABEL[doc.status] ?? doc.status}</span>
            ${doc.urgency === 'urgent' ? raw('<span class="tag tag--urgent">긴급</span>') : ''}
            <span title="${doc.title}">${doc.title}</span>
            <small style="color:var(--text-3);font-weight:400">${doc.doc_no}</small>
          </div>

          <div class="spacer"></div>

          ${original ? raw(html`
            <div class="toolbar__group" style="border:0;padding:0;margin:0">
              <button class="tool" data-act="zoom-out" title="축소">－</button>
              <span data-zoom style="font-size:12px;min-width:44px;text-align:center;color:var(--text-2)">100%</span>
              <button class="tool" data-act="zoom-in" title="확대">＋</button>
              <button class="tool" data-act="fit-width" title="너비 맞춤">↔</button>
              <button class="tool" data-act="fit-page" title="전체 보기">⊡</button>
              <button class="tool" data-act="rotate-view" title="화면만 회전">⟳</button>
              <button class="tool" data-act="find" title="문서 안 찾기">🔍</button>
            </div>`) : ''}

          ${canEdit && original ? raw(html`
            <div class="toolbar__group" style="border:0;padding:0;margin:0">
              <button class="btn btn--sm" data-act="pageops">📄 페이지</button>
              <button class="btn btn--sm" data-act="formfill">🧾 양식 입력</button>
              <button class="btn btn--sm" data-act="textedit">✏️ 글자 고치기</button>
            </div>`) : ''}

          <div class="toolbar__group" style="border:0;padding:0;margin:0">
            ${canEdit ? raw(html`<button class="btn btn--sm" data-act="upload">📎 PDF ${original ? '교체' : '올리기'}</button>`) : ''}
            <button class="btn btn--sm" data-act="download">⬇ 내려받기</button>
          </div>
        </div>

        ${canAnnotate && original
          ? raw(toolbarHtml({ hasSign: !!user?.has_sign, hasStamp: !!user?.has_stamp }))
          : ''}
      </div>

      <div class="panetabs">
        <button data-pane-tab="thumbs">페이지</button>
        <button data-pane-tab="stage" class="is-active">본문</button>
        <button data-pane-tab="side">결재선</button>
      </div>

      <div class="docview__thumbs" data-thumbs></div>
      <div class="docview__stage" data-stage></div>
      <div class="docview__side" data-side></div>
    </div>`;
}

// ─────────────────────────────  PDF 열기  ─────────────────────────────

async function openPdf(root, ctx, signal) {
  const stage = $('[data-stage]', root);
  stage.innerHTML = spinner('PDF를 그리는 중…');

  const blob = await api.get(`/api/documents/${ctx.id}/file/${ctx.original.id}/content`, { signal });
  ctx.pdfBytes = new Uint8Array(await blob.arrayBuffer());
  stage.replaceChildren();

  const viewer = new PdfViewer(stage, {
    thumbs: $('[data-thumbs]', root),
    onScaleChange: (s) => { const el = $('[data-zoom]', root); if (el) el.textContent = `${Math.round(s * 100)}%`; },
    onRendered: () => ctx.editor?.renderAll(),
  });
  ctx.viewer = viewer;

  // 복사본을 넘긴다 — pdf.js가 원본 버퍼를 가져가 버리면 페이지 조작에서 쓸 수 없다
  await viewer.load(ctx.pdfBytes.slice());

  const editor = new AnnotationEditor(viewer, {
    canEdit: ctx.detail.permissions.annotate,
    userId: me()?.id,
    isAdmin: me()?.role === 'admin',
    onChange: () => scheduleSave(ctx),
  });
  editor.onError = (m) => toast(m, 'err');
  ctx.editor = editor;
  ctx.textEdit = new TextEditMode(viewer, editor);

  const { annotations } = await api.get(`/api/documents/${ctx.id}/annotations`, { signal });
  editor.setAnnotations(annotations);

  if (ctx.detail.permissions.annotate) {
    ctx.toolbar = wireToolbar(root, editor, viewer);
    ctx.toolbar.setSaveState('saved');
  }

  // 창 크기가 바뀌면 너비 맞춤을 다시 계산한다
  const ro = new ResizeObserver(debounce(() => {
    if (typeof viewer.zoomMode === 'string') viewer.layout().then(() => editor.renderAll());
  }, 220));
  ro.observe(stage);
  const origDestroy = ctx.destroy.bind(ctx);
  ctx.destroy = () => { ro.disconnect(); origDestroy(); };
}

// ─────────────────────────────  자동 저장  ─────────────────────────────

function scheduleSave(ctx) {
  ctx.dirty = true;
  ctx.toolbar?.setSaveState('dirty');
  clearTimeout(ctx.saveTimer);
  ctx.saveTimer = setTimeout(() => saveNow(ctx), 1100);
}

async function saveNow(ctx) {
  if (!ctx.dirty || !ctx.editor) return;
  ctx.toolbar?.setSaveState('saving');
  try {
    const { annotations } = await api.put(`/api/documents/${ctx.id}/annotations`, {
      annotations: ctx.editor.toPayload(),
    });
    // 서버가 발급한 진짜 id로 갈아끼워야 다음 저장에서 중복 생성되지 않는다
    ctx.editor.setAnnotations(annotations);
    ctx.dirty = false;
    ctx.toolbar?.setSaveState('saved');
  } catch (e) {
    ctx.toolbar?.setSaveState('error');
    toastError(e);
  }
}

// ─────────────────────────────  상단 버튼  ─────────────────────────────

function wireChrome(root, ctx) {
  const view = $('[data-docview]', root);

  $$('[data-pane-tab]', root).forEach((btn) =>
    btn.addEventListener('click', () => {
      view.dataset.pane = btn.dataset.paneTab;
      $$('[data-pane-tab]', root).forEach((b) => b.classList.toggle('is-active', b === btn));
      // 탭을 되돌아오면 페이지 크기가 달라져 있을 수 있다
      if (btn.dataset.paneTab === 'stage') ctx.viewer?.layout().then(() => ctx.editor?.renderAll());
    }));

  root.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const v = ctx.viewer;

    try {
      switch (act) {
        case 'back': history.length > 1 ? history.back() : (location.hash = '#/inbox'); break;
        case 'zoom-in': v?.zoomBy(1.2).then(() => ctx.editor?.renderAll()); break;
        case 'zoom-out': v?.zoomBy(1 / 1.2).then(() => ctx.editor?.renderAll()); break;
        case 'fit-width': v?.setZoom('fit-width').then(() => ctx.editor?.renderAll()); break;
        case 'fit-page': v?.setZoom('fit-page').then(() => ctx.editor?.renderAll()); break;
        case 'rotate-view': v?.rotateView(90).then(() => ctx.editor?.renderAll()); break;
        case 'find': await findInDoc(ctx); break;
        case 'upload': await uploadPdf(ctx); break;
        case 'download': await downloadMenu(ctx); break;
        case 'pageops': await pageOpsDialog(ctx); break;
        case 'formfill': await formFillDialog(ctx); break;
        case 'textedit': await toggleTextEdit(root, ctx); break;
        case 'setline': await setLine(root, ctx); break;
        case 'submit': await submitDoc(ctx); break;
        case 'withdraw': await withdrawDoc(ctx); break;
        case 'approve': await actOnDoc(ctx, 'approve'); break;
        case 'reject': await actOnDoc(ctx, 'reject'); break;
        case 'arbitrate': await actOnDoc(ctx, 'arbitrate'); break;
        case 'edit-meta': await editMeta(ctx); break;
        case 'discard': await discardDoc(ctx); break;
        default: break;
      }
    } catch (err) {
      toastError(err);
    }
  });
}

async function toggleTextEdit(root, ctx) {
  const on = await ctx.textEdit.toggle();
  $('[data-act="textedit"]', root)?.classList.toggle('btn--primary', on);
}

async function findInDoc(ctx) {
  const term = await promptDialog('문서에서 찾을 낱말을 입력하세요.', {
    title: '문서 안 찾기', multiline: false, okText: '찾기', placeholder: '예: 지출',
  });
  if (!term) return;

  const hits = await ctx.viewer.search(term);
  if (!hits.length) return toast(`‘${term}’ 을(를) 찾지 못했습니다.`, 'err');

  await modal({
    title: `‘${term}’ 검색 결과 ${hits.length}건`,
    body: html`<div class="doclist">${raw(hits.slice(0, 80).map((h) => html`
      <div class="docrow" data-go="${h.page}" style="grid-template-columns:auto 1fr">
        <div class="docrow__no">${h.page}쪽</div>
        <div style="font-size:13px">…${h.snippet}…</div>
      </div>`).join(''))}</div>`,
    onMount(body, close) {
      body.addEventListener('click', (e) => {
        const row = e.target.closest('[data-go]');
        if (!row) return;
        ctx.viewer.goToPage(Number(row.dataset.go));
        close('go');
      });
    },
  });
}

async function uploadPdf(ctx) {
  const file = await pickFile('application/pdf');
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    return toast('PDF 파일만 올릴 수 있습니다.', 'err');
  }

  if (ctx.original && ctx.editor?.items.length) {
    const ok = await confirmDialog(
      `이미 넣은 표시 ${ctx.editor.items.length}개가 새 문서에는 맞지 않아 모두 지워집니다.\n계속할까요?`,
      { okText: '교체', danger: true, title: 'PDF 교체' },
    );
    if (!ok) return;
  }

  toast('올리는 중…');
  await api.upload(`/api/documents/${ctx.id}/file`, file, file.name);
  toast('PDF를 올렸습니다.', 'ok');
  reload();
}

async function downloadMenu(ctx) {
  const { doc } = ctx;
  const choice = await modal({
    title: '내려받기',
    body: html`
      <div class="actbar">
        ${ctx.finalFile ? raw(html`
          <button class="btn btn--primary btn--block" data-close="final">
            결재 완료본 (도장·결재란 포함)</button>`) : ''}
        <button class="btn btn--block" data-close="preview">
          현재 상태 미리보기 ${doc.status === 'approved' ? '' : '(미결재 표시가 찍힙니다)'}</button>
        <button class="btn btn--block" data-close="original">업로드 원본 그대로</button>
      </div>
      <p class="hint" style="margin-top:12px;line-height:1.7">
        ‘미리보기’와 ‘완료본’은 서버가 원본 + 표시 + 결재란을 합쳐 그 자리에서 만듭니다.
        완료본은 위변조 검증이 가능합니다.
      </p>`,
    footer: '<button class="btn" data-close="cancel">닫기</button>',
  });
  if (!choice || choice === 'cancel') return;

  toast('파일을 만드는 중…');
  const blob = await api.get(`/api/documents/${ctx.id}/download`, { query: { kind: choice } });
  const suffix = { final: '', preview: '_미리보기', original: '_원본' }[choice] ?? '';
  const result = await saveFile(blob, `${doc.doc_no}_${safe(doc.title)}${suffix}.pdf`);
  if (result === 'downloaded') toast('내려받았습니다.', 'ok');
}

// ─────────────────────────────  페이지 조작  ─────────────────────────────

async function pageOpsDialog(ctx) {
  const total = ctx.viewer?.pageCount ?? 0;
  const current = ctx.viewer?.currentPage ?? 1;

  const choice = await modal({
    title: `페이지 조작 — 현재 ${current}쪽 / 전체 ${total}쪽`,
    body: html`
      <div class="actbar">
        <div class="actbar__row">
          <button class="btn" data-close="rot-left">↺ ${current}쪽 왼쪽 회전</button>
          <button class="btn" data-close="rot-right">↻ ${current}쪽 오른쪽 회전</button>
        </div>
        <button class="btn btn--block" data-close="rot-all">전체 페이지 오른쪽 회전</button>
        <button class="btn btn--block" data-close="move">${current}쪽 순서 옮기기</button>
        <button class="btn btn--block btn--danger" data-close="del" ${raw(total <= 1 ? 'disabled' : '')}>
          ${current}쪽 삭제</button>
        <hr>
        <button class="btn btn--block" data-close="merge">다른 PDF 뒤에 붙이기</button>
        <button class="btn btn--block" data-close="images">사진·스캔 이미지를 PDF로 추가</button>
      </div>
      <p class="hint" style="margin-top:12px">
        회전·병합은 넣어 둔 표시가 그대로 유지됩니다.
        페이지를 <b>삭제</b>하면 그 페이지의 표시만 함께 지워집니다.
      </p>`,
    footer: '<button class="btn" data-close="cancel">닫기</button>',
  });
  if (!choice || choice === 'cancel') return;

  const bytes = ctx.pdfBytes;
  let result;

  switch (choice) {
    case 'rot-left': result = await rotatePages(bytes, [current], -90); break;
    case 'rot-right': result = await rotatePages(bytes, [current], 90); break;
    case 'rot-all':
      result = await rotatePages(bytes, Array.from({ length: total }, (_, i) => i + 1), 90);
      break;

    case 'del': {
      const ok = await confirmDialog(`${current}쪽을 삭제할까요? 이 페이지에 넣은 표시도 함께 사라집니다.`,
        { okText: '삭제', danger: true });
      if (!ok) return;
      result = await deletePages(bytes, [current]);
      break;
    }

    case 'move': {
      const target = await promptDialog(
        `${current}쪽을 몇 번째로 옮길까요? (1 ~ ${total})`,
        { title: '순서 옮기기', multiline: false, okText: '옮기기', placeholder: String(current) },
      );
      const to = Number(target);
      if (!to || to < 1 || to > total) return toast('페이지 번호가 올바르지 않습니다.', 'err');
      result = await movePage(bytes, current, to);
      break;
    }

    case 'merge': {
      const file = await pickFile('application/pdf');
      if (!file) return;
      result = await mergePdf(bytes, new Uint8Array(await file.arrayBuffer()));
      toast(`${result.added}쪽을 붙였습니다.`);
      break;
    }

    case 'images': {
      const files = await pickFile('image/png,image/jpeg', true);
      if (!files?.length) return;
      const imgPdf = await pdfFromImages(files);
      result = await mergePdf(bytes, imgPdf);
      break;
    }
    default: return;
  }

  await applyPageResult(ctx, result);
}

/** 바뀐 PDF를 올리고, 주석 페이지 번호를 옮겨 다시 저장한다 */
async function applyPageResult(ctx, result) {
  toast('적용하는 중…');
  const { items, dropped } = remapAnnotations(ctx.editor?.items ?? [], result.pageMap);

  const blob = new Blob([result.bytes], { type: 'application/pdf' });
  await api.upload(`/api/documents/${ctx.id}/file`, blob, ctx.original?.orig_name ?? 'document.pdf');

  // 파일이 바뀌면 서버가 예전 주석을 지우므로, 옮긴 좌표로 새로 넣어 준다
  if (items.length) {
    await api.put(`/api/documents/${ctx.id}/annotations`, {
      annotations: items.map((a, i) => ({
        page: a.page, type: a.type, x: a.x, y: a.y, w: a.w, h: a.h,
        rotation: a.rotation ?? 0, z: i, data: a.data ?? {},
      })),
    });
  }

  toast(dropped ? `적용했습니다. 삭제된 페이지의 표시 ${dropped}개는 함께 지워졌습니다.` : '적용했습니다.', 'ok');
  reload();
}

// ─────────────────────────────  양식 입력  ─────────────────────────────

async function formFillDialog(ctx) {
  const fields = await readFields(ctx.pdfBytes);

  await modal({
    title: '양식 입력',
    width: 620,
    body: html`
      <div data-form>${raw(fieldsHtml(fields))}</div>
      ${fields.length ? raw(html`<p class="hint" style="margin-top:8px">
        저장하면 입력값이 PDF에 고정(flatten)되어 이후에는 바뀌지 않습니다.</p>`) : ''}`,
    footer: fields.length
      ? '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>저장</button>'
      : '<button class="btn" data-close="cancel">닫기</button>',
    onMount(body, close, dlg) {
      $('[data-ok]', dlg)?.addEventListener('click', async (e) => {
        e.preventDefault();
        try {
          const values = collectValues($('[data-form]', body));
          const out = await fillFields(ctx.pdfBytes, values, { flatten: true });
          if (out.warning) toast('입력값은 넣었지만 고정에는 실패했습니다. 최종본에서 확인해 주세요.', 'err');
          close('ok');
          await applyPageResult(ctx, { bytes: out.bytes, pageMap: identity(ctx.viewer.pageCount) });
        } catch (err) {
          toastError(err);
        }
      });
    },
  });
}

// ─────────────────────────────  우측 패널  ─────────────────────────────

function renderSide(root, ctx) {
  const { document: doc, drafter, files, line, pendingLine, permissions } = ctx.detail;
  const side = $('[data-side]', root);
  const editingLine = pendingLine ?? line;

  side.innerHTML = html`
    <div class="side__section">
      <h3>문서 정보</h3>
      <dl class="side__meta">
        <dt>문서번호</dt><dd>${doc.doc_no}${doc.round > 1 ? ` (${doc.round}차)` : ''}</dd>
        <dt>기안자</dt><dd>${drafter?.name ?? ''} ${drafter?.rank_title ?? ''}</dd>
        <dt>부서</dt><dd>${drafter?.dept_name ?? '-'}</dd>
        <dt>기안일</dt><dd>${fmtDate(doc.created_at)}</dd>
        ${doc.submitted_at ? raw(html`<dt>상신일</dt><dd>${fmtDate(doc.submitted_at)}</dd>`) : ''}
        ${doc.closed_at ? raw(html`<dt>종료일</dt><dd>${fmtDate(doc.closed_at)}</dd>`) : ''}
      </dl>
      ${doc.body ? raw(html`<p style="margin:10px 0 0;padding-top:10px;border-top:1px dashed var(--line);
          font-size:13px;white-space:pre-wrap">${doc.body}</p>`) : ''}
      ${permissions.editDraft ? raw('<button class="btn btn--sm" data-act="edit-meta" style="margin-top:10px">제목·내용 수정</button>') : ''}
    </div>

    <div class="side__section">
      <h3>결재선 ${pendingLine ? '(다음 회차)' : ''}</h3>
      ${raw(lineHtml(editingLine, doc))}
      ${permissions.editDraft
        ? raw('<button class="btn btn--sm btn--block" data-act="setline" style="margin-top:10px">결재선 지정</button>')
        : ''}
    </div>

    ${raw(actionsHtml(ctx))}

    ${files.length > 1 ? raw(html`
      <div class="side__section">
        <h3>파일</h3>
        ${raw(files.map((f) => html`
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:12.5px;padding:3px 0">
            <span>${f.kind === 'final' ? '최종본' : '원본'} v${f.version} · ${f.page_count}쪽</span>
            <span style="color:var(--text-3)">${fmtSize(f.size)}</span>
          </div>`).join(''))}
      </div>`) : ''}

    <div class="side__section">
      <h3>처리 이력</h3>
      <div data-history>${raw(spinner('불러오는 중…'))}</div>
    </div>`;

  loadHistory(ctx, $('[data-history]', side));
}

function lineHtml(line, doc) {
  const progress = line.filter((s) => s.kind !== 'refer');
  const refers = line.filter((s) => s.kind === 'refer');

  if (!progress.length) {
    return html`<p class="hint">결재선이 아직 없습니다.</p>`;
  }

  const rows = progress.map((s) => {
    const isCurrent = s.status === 'current';
    const delegated = s.acted_by && s.acted_by !== s.approver_id;
    return html`
      <div class="step is-${s.status}${isCurrent ? ' is-current' : ''}">
        <div class="step__no">${s.step_no}</div>
        <div>
          <div class="step__name">${s.approver_name} ${s.approver_rank ?? ''}
            ${s.kind === 'agree' ? raw('<span class="tag tag--draft">합의</span>') : ''}
            ${s.can_arbitrate ? raw('<span class="tag tag--draft">전결가능</span>') : ''}
          </div>
          <div class="step__sub">
            ${s.approver_dept ?? ''}
            · ${STEP_STATUS_LABEL[s.status] ?? s.status}
            ${s.acted_at ? ` · ${fmtDate(s.acted_at)}` : ''}
            ${delegated ? ` · ${s.acted_by_name} 대결` : ''}
          </div>
        </div>
        ${s.has_snapshot
          ? raw(html`<img class="step__stamp" src="/api/steps/${s.id}/snapshot" alt="도장">`)
          : ''}
        ${s.comment ? raw(html`<div class="step__comment">${s.comment}</div>`) : ''}
      </div>`;
  }).join('');

  const referHtml = refers.length
    ? html`<p style="margin:10px 0 0;font-size:12.5px;color:var(--text-2)">
        참조: ${raw(refers.map((r) => esc(`${r.approver_name} ${r.approver_rank ?? ''}`.trim())
          + (r.status === 'viewed' ? ' <span style="color:var(--ok)">✓</span>' : '')).join(', '))}
      </p>`
    : '';

  return html`<div class="steps">${raw(rows)}</div>${raw(referHtml)}`;
}

function actionsHtml(ctx) {
  const { document: doc, permissions } = ctx.detail;
  const buttons = [];

  if (permissions.act) {
    buttons.push(html`
      <div class="actbar__row">
        <button class="btn btn--ok" data-act="approve">✓ 승인</button>
        <button class="btn btn--danger" data-act="reject">✕ 반려</button>
      </div>`);
    if (permissions.canArbitrate) {
      buttons.push('<button class="btn btn--block" data-act="arbitrate">전결 처리 (여기서 종결)</button>');
    }
  }

  if (permissions.isDrafter) {
    if (doc.status === 'draft' || doc.status === 'rejected') {
      buttons.push(html`<button class="btn btn--primary btn--block" data-act="submit">
        ${doc.status === 'rejected' ? '수정 후 재상신' : '상신하기'}</button>`);
      buttons.push('<button class="btn btn--block btn--ghost" data-act="discard" style="color:var(--danger)">문서 폐기</button>');
    }
    if (doc.status === 'pending') {
      buttons.push('<button class="btn btn--block" data-act="withdraw">결재 회수</button>');
    }
  }

  if (!buttons.length) return '';

  return html`<div class="side__section">
    <h3>${permissions.act ? '내 결재' : '문서 처리'}</h3>
    <div class="actbar">${raw(buttons.join(''))}</div>
    ${permissions.act ? raw(html`<p class="hint" style="margin-top:9px">
      승인하면 등록해 둔 도장이 결재란에 자동으로 찍힙니다.</p>`) : ''}
  </div>`;
}

async function loadHistory(ctx, target) {
  try {
    const { history } = await api.get(`/api/documents/${ctx.id}/history`);
    const LABEL = {
      doc_create: '기안 작성', doc_update: '내용 수정', submit: '상신', approve: '승인',
      reject: '반려', arbitrate: '전결', withdraw: '회수', finalize: '최종본 생성',
      file_upload: 'PDF 첨부', file_replace: 'PDF 교체', annot_save: '표시 수정',
      doc_download: '내려받기', doc_view: '열람', doc_delete: '폐기',
    };
    // 열람 기록은 너무 많아 이력에서는 뺀다 (감사로그에는 그대로 남는다)
    const rows = history.filter((h) => h.action !== 'doc_view' && h.action !== 'annot_save');

    target.innerHTML = rows.length
      ? html`<div class="history">${raw(rows.map((h) => html`
          <div class="history__item">
            <div>
              <span class="history__who">${h.user_name ?? '시스템'}</span>
              <span style="color:var(--text-2)"> · ${LABEL[h.action] ?? h.action}</span>
              ${h.detail?.comment ? raw(html`<div style="color:var(--text-3);font-size:11.5px">“${h.detail.comment}”</div>`) : ''}
            </div>
            <div class="history__when">${fmtDate(h.created_at)}</div>
          </div>`).join(''))}</div>`
      : '<p class="hint">아직 이력이 없습니다.</p>';
  } catch {
    target.innerHTML = '<p class="hint">이력을 불러오지 못했습니다.</p>';
  }
}

// ─────────────────────────────  결재 행위  ─────────────────────────────

async function setLine(root, ctx) {
  const changed = await openLineBuilder({
    docId: ctx.id,
    current: ctx.detail.pendingLine ?? ctx.detail.line,
  });
  if (changed) reload();
}

async function submitDoc(ctx) {
  await saveNow(ctx);
  const line = (ctx.detail.pendingLine ?? ctx.detail.line).filter((s) => s.kind !== 'refer');
  if (!line.length) {
    toast('결재선을 먼저 지정하세요.', 'err');
    return setLine(null, ctx);
  }

  const names = line.map((s) => `${s.step_no}. ${s.approver_name} ${s.approver_rank ?? ''}`.trim()).join('\n');
  const ok = await confirmDialog(`아래 순서로 결재를 올립니다.\n\n${names}\n\n상신하면 결재가 진행될 때까지 내용을 고칠 수 없습니다.`,
    { okText: '상신', title: '결재 상신' });
  if (!ok) return;

  await api.post(`/api/documents/${ctx.id}/submit`);
  toast('상신했습니다.', 'ok');
  refreshStats();
  reload();
}

async function withdrawDoc(ctx) {
  const ok = await confirmDialog('결재를 회수해 임시저장 상태로 되돌릴까요?\n이미 누군가 결재했다면 회수할 수 없습니다.',
    { okText: '회수' });
  if (!ok) return;
  await api.post(`/api/documents/${ctx.id}/withdraw`);
  toast('회수했습니다.', 'ok');
  refreshStats();
  reload();
}

async function actOnDoc(ctx, action) {
  const LABELS = {
    approve: { title: '승인', okText: '승인', required: false, danger: false },
    reject: { title: '반려', okText: '반려', required: true, danger: true },
    arbitrate: { title: '전결 처리', okText: '전결', required: false, danger: false },
  };
  const cfg = LABELS[action];

  const notice = action === 'arbitrate'
    ? '전결로 처리하면 이후 결재자는 모두 생략되고 문서가 바로 완료됩니다.\n\n'
    : action === 'reject'
      ? '반려하면 문서가 기안자에게 돌아갑니다. 사유는 기안자에게 그대로 전달됩니다.\n\n'
      : '';

  const comment = await promptDialog(`${notice}의견을 남겨 주세요.${cfg.required ? ' (필수)' : ' (선택)'}`, {
    title: cfg.title,
    okText: cfg.okText,
    required: cfg.required,
    placeholder: cfg.required ? '반려 사유를 적어 주세요' : '의견 (없으면 비워 두세요)',
  });
  if (comment === null) return;

  const res = await api.post(`/api/documents/${ctx.id}/action`, { action, comment });
  if (res.finalizeWarning) toast(res.finalizeWarning, 'err');
  else toast(`${cfg.title} 처리했습니다.`, 'ok');

  refreshStats();
  reload();
}

async function editMeta(ctx) {
  const { document: doc } = ctx.detail;
  let saved = false;

  await modal({
    title: '제목 · 내용 수정',
    body: html`
      <div class="field"><label for="m-title">제목</label>
        <input id="m-title" data-title value="${doc.title}"></div>
      <div class="field"><label for="m-body">기안 사유 / 내용</label>
        <textarea id="m-body" data-body rows="6">${doc.body ?? ''}</textarea></div>
      <div class="field"><label for="m-urg">중요도</label>
        <select id="m-urg" data-urgency>
          <option value="normal"${doc.urgency === 'normal' ? ' selected' : ''}>보통</option>
          <option value="urgent"${doc.urgency === 'urgent' ? ' selected' : ''}>긴급</option>
        </select></div>`,
    footer: '<button class="btn" data-close="cancel">취소</button><button class="btn btn--primary" data-ok>저장</button>',
    onMount(body, close, dlg) {
      $('[data-ok]', dlg).addEventListener('click', async (e) => {
        e.preventDefault();
        const title = $('[data-title]', body).value.trim();
        if (!title) return toast('제목을 입력하세요.', 'err');
        try {
          await api.patch(`/api/documents/${ctx.id}`, {
            title,
            body: $('[data-body]', body).value,
            urgency: $('[data-urgency]', body).value,
          });
          saved = true;
          close('ok');
        } catch (err) { toastError(err); }
      });
    },
  });

  if (saved) { toast('저장했습니다.', 'ok'); reload(); }
}

async function discardDoc(ctx) {
  const ok = await confirmDialog('이 문서를 폐기할까요? 목록에서 사라집니다.', { okText: '폐기', danger: true });
  if (!ok) return;
  await api.del(`/api/documents/${ctx.id}`);
  toast('폐기했습니다.', 'ok');
  location.hash = '#/drafted';
}

// ─────────────────────────────  도우미  ─────────────────────────────

/** 같은 주소를 다시 그린다 (해시가 안 바뀌면 hashchange가 안 뜨므로 직접 쏜다) */
function reload() {
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve(multiple ? [...input.files] : input.files?.[0] ?? null);
    input.oncancel = () => resolve(multiple ? [] : null);
    input.click();
  });
}

const identity = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, i + 1]));
const safe = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export { STEP_KIND_LABEL };
