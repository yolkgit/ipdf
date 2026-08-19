/**
 * PDF 양식(AcroForm) 입력.
 *
 * PDF 안에 이미 입력 칸이 들어 있는 문서라면 그 칸을 읽어 화면에 폼을 만들고,
 * 채운 값을 다시 PDF에 써넣은 뒤 flatten 해서 고정한다.
 * flatten 하면 이후에 값이 바뀌지 않으므로 결재 문서로 안전하다.
 */
import { PDFDocument } from 'pdf-lib';
import { esc, html, raw } from '../ui.js';

const load = (bytes) => PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });

/** 입력 칸 목록을 뽑는다. 칸이 없으면 빈 배열. */
export async function readFields(bytes) {
  let form;
  try {
    form = (await load(bytes)).getForm();
  } catch {
    return [];
  }

  return form.getFields().map((f) => {
    const type = f.constructor.name; // PDFTextField / PDFCheckBox / PDFDropdown / PDFRadioGroup
    const base = { name: f.getName(), type, readOnly: f.isReadOnly?.() ?? false };
    try {
      if (type === 'PDFTextField') {
        return { ...base, kind: 'text', value: f.getText() ?? '', multiline: f.isMultiline?.() ?? false };
      }
      if (type === 'PDFCheckBox') return { ...base, kind: 'check', value: f.isChecked() };
      if (type === 'PDFDropdown') {
        return { ...base, kind: 'select', value: f.getSelected()?.[0] ?? '', options: f.getOptions() };
      }
      if (type === 'PDFRadioGroup') {
        return { ...base, kind: 'radio', value: f.getSelected() ?? '', options: f.getOptions() };
      }
    } catch {
      /* 읽을 수 없는 칸은 건너뛴다 */
    }
    return { ...base, kind: 'unsupported' };
  }).filter((f) => f.kind !== 'unsupported');
}

/**
 * 값을 채워 넣고 flatten 한다.
 * @param values { [fieldName]: string|boolean }
 */
export async function fillFields(bytes, values, { flatten = true } = {}) {
  const pdf = await load(bytes);
  const form = pdf.getForm();

  for (const [name, value] of Object.entries(values)) {
    let field;
    try {
      field = form.getField(name);
    } catch {
      continue; // 사이에 양식이 바뀌었을 수 있다
    }
    const type = field.constructor.name;
    try {
      if (type === 'PDFTextField') field.setText(String(value ?? ''));
      else if (type === 'PDFCheckBox') value ? field.check() : field.uncheck();
      else if (type === 'PDFDropdown' || type === 'PDFRadioGroup') {
        if (value) field.select(String(value));
      }
    } catch (e) {
      console.warn(`양식 칸 '${name}' 채우기 실패:`, e.message);
    }
  }

  if (flatten) {
    try {
      // 한글이 들어간 칸은 폰트가 없으면 flatten 이 실패할 수 있다.
      // 그때는 값만 채운 채로 두고(수정 가능 상태) 진행한다.
      form.flatten();
    } catch (e) {
      console.warn('양식 고정(flatten) 실패 — 입력값은 유지됩니다:', e.message);
      return { bytes: await pdf.save(), flattened: false, warning: e.message };
    }
  }
  return { bytes: await pdf.save(), flattened: flatten };
}

/** 입력 칸들을 화면 폼 HTML로 */
export function fieldsHtml(fields) {
  if (!fields.length) {
    return html`<p class="hint">이 PDF에는 입력 칸(양식 필드)이 없습니다.
      텍스트 도구로 직접 글자를 넣어 주세요.</p>`;
  }

  return fields.map((f) => {
    const id = `fld_${cssId(f.name)}`;
    const disabled = f.readOnly ? 'disabled' : '';

    if (f.kind === 'check') {
      return html`<div class="field">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="${id}" data-field="${f.name}" ${raw(f.value ? 'checked' : '')} ${raw(disabled)}
                 style="width:auto;min-height:auto">
          ${f.name}
        </label></div>`;
    }

    if (f.kind === 'select' || f.kind === 'radio') {
      return html`<div class="field">
        <label for="${id}">${f.name}</label>
        <select id="${id}" data-field="${f.name}" ${raw(disabled)}>
          <option value="">— 선택 —</option>
          ${raw((f.options ?? []).map(
            (o) => `<option value="${esc(o)}"${o === f.value ? ' selected' : ''}>${esc(o)}</option>`).join(''))}
        </select></div>`;
    }

    return html`<div class="field">
      <label for="${id}">${f.name}</label>
      ${raw(f.multiline
        ? `<textarea id="${id}" data-field="${esc(f.name)}" ${disabled}>${esc(f.value)}</textarea>`
        : `<input id="${id}" data-field="${esc(f.name)}" value="${esc(f.value)}" ${disabled}>`)}
    </div>`;
  }).join('');
}

/** 폼 DOM 에서 값 모으기 */
export function collectValues(root) {
  const out = {};
  for (const node of root.querySelectorAll('[data-field]')) {
    out[node.dataset.field] = node.type === 'checkbox' ? node.checked : node.value;
  }
  return out;
}

const cssId = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '_');
