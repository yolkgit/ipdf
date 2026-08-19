/**
 * 내 서명·도장 보관함.
 *
 * 여러 개를 이름 붙여 등록해 두고 문서마다 골라 찍는다.
 * 이 컴퓨터의 브라우저에만 저장되며 어디로도 올라가지 않는다.
 */
import { STORE, tx } from './db.js';

export const KIND = { SIGN: 'sign', STAMP: 'stamp' };
export const KIND_LABEL = { sign: '서명', stamp: '도장' };

/**
 * 보관하기 전에 이미지를 줄인다.
 * 도장·서명은 문서에서 기껏해야 몇 cm 크기라 720px 이면 충분하다.
 * 원본 사진을 그대로 두면 보관함도, 저장한 PDF도 쓸데없이 무거워진다.
 */
export async function shrinkImage(dataUrl, maxPx = 720) {
  const img = await loadImage(dataUrl);
  const scale = Math.min(1, maxPx / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && dataUrl.length < 400_000) return dataUrl;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png'); // 투명 배경을 살려야 하므로 PNG
}

export const loadImage = (src) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지를 읽지 못했습니다.'));
    img.src = src;
  });

// ─────────────────────────────  보관함  ─────────────────────────────

/** @param {'sign'|'stamp'} [kind] 없으면 전부 */
export async function listStamps(kind) {
  const all = (await tx(STORE.STAMPS, 'readonly', (s) => s.getAll())) ?? [];
  const items = kind ? all.filter((x) => x.kind === kind) : all;
  return items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt);
}

export const getStamp = (id) => tx(STORE.STAMPS, 'readonly', (s) => s.get(id));

export async function addStamp({ name, kind, dataUrl }) {
  const item = {
    id: crypto.randomUUID(),
    name: (name || '').trim() || defaultName(kind),
    kind: kind === KIND.SIGN ? KIND.SIGN : KIND.STAMP,
    dataUrl: await shrinkImage(dataUrl),
    order: (await listStamps()).length,
    createdAt: Date.now(),
  };
  await tx(STORE.STAMPS, 'readwrite', (s) => s.put(item));
  return item;
}

export async function updateStamp(id, patch) {
  const item = await getStamp(id);
  if (!item) return null;
  const next = { ...item, ...patch };
  if (patch.name !== undefined) next.name = String(patch.name).trim() || item.name;
  await tx(STORE.STAMPS, 'readwrite', (s) => s.put(next));
  return next;
}

export const deleteStamp = (id) => tx(STORE.STAMPS, 'readwrite', (s) => s.delete(id));

const defaultName = (kind) => (kind === KIND.SIGN ? '서명' : '도장');

// ─────────────────────────────  마지막에 쓴 것 기억  ─────────────────────────────
//
// 도장을 여러 개 등록해도 보통은 늘 쓰던 걸 쓴다. 그 하나는 바로 찍히게 한다.

const LAST_KEY = 'dhpdf.lastStamp';

export function rememberLast(kind, id) {
  try {
    const map = JSON.parse(localStorage.getItem(LAST_KEY) || '{}');
    map[kind] = id;
    localStorage.setItem(LAST_KEY, JSON.stringify(map));
  } catch { /* 저장 못 해도 동작에는 지장 없다 */ }
}

export function lastUsedId(kind) {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) || '{}')[kind] ?? null;
  } catch {
    return null;
  }
}

/**
 * 이 종류에서 "기본으로 쓸" 항목을 고른다.
 * 마지막에 쓴 것 → 없으면 첫 번째 → 아무것도 없으면 null.
 */
export async function preferredStamp(kind) {
  const items = await listStamps(kind);
  if (!items.length) return null;
  const lastId = lastUsedId(kind);
  return items.find((x) => x.id === lastId) ?? items[0];
}

// ─────────────────────────────  예전 저장분 옮기기  ─────────────────────────────
//
// 처음에는 localStorage 에 서명·도장을 하나씩만 담았다. 그때 등록해 둔 게 있으면
// 보관함으로 옮겨 준다 (한 번만 실행된다).

const MIGRATED = 'dhpdf.stampsMigrated';

export async function migrateLegacy() {
  try {
    if (localStorage.getItem(MIGRATED)) return;
    for (const kind of [KIND.SIGN, KIND.STAMP]) {
      const old = localStorage.getItem(`dhpdf.${kind}`);
      if (old?.startsWith('data:image/')) {
        await addStamp({ kind, dataUrl: old, name: KIND_LABEL[kind] });
        localStorage.removeItem(`dhpdf.${kind}`);
      }
    }
    localStorage.setItem(MIGRATED, '1');
  } catch (e) {
    console.warn('예전 서명·도장을 옮기지 못했습니다:', e);
  }
}
