/**
 * 한글 폰트에서 실제로 쓴 글자만 잘라낸다 (harfbuzz WASM).
 *
 * ⚠ 왜 이게 필요한가
 * pdf-lib 에도 `embedFont(bytes, { subset: true })` 가 있지만, CJK 에서 글리프 외곽선을
 * 깨뜨린다. 그러면 "글자를 복사하면 나오는데 화면에는 안 보이는" PDF가 만들어진다.
 * 텍스트 추출로는 이 문제가 안 잡히므로 실제로 렌더해 봐야 알 수 있다. (pdf-lib #1232)
 *
 * 그래서 harfbuzz 로 먼저 정확히 잘라낸 뒤, pdf-lib 에는 통째로(subset:false) 넘긴다.
 * Noto Sans KR 10MB → 보통 20~40KB.
 *
 * node_modules/subset-font 의 Node 구현을 브라우저용으로 옮긴 것이다.
 */

const WASM_URL = '/vendor/hb-subset.wasm';
const FONT_URL = '/fonts/NotoSansKR-VF.ttf';

let hbPromise = null;
let fontPromise = null;

const loadHarfbuzz = () =>
  (hbPromise ??= WebAssembly.instantiateStreaming(fetch(WASM_URL)).then(({ instance }) => instance.exports));

/**
 * WASM 을 가져오는 방법을 갈아끼운다.
 * 브라우저는 위 기본값을 쓰고, Node 테스트는 파일에서 직접 읽어 같은 코드를 검증한다.
 */
export function useHarfbuzz(loader) {
  hbPromise = loader();
}

/** 원본 폰트(10MB)는 한 번만 받아 캐시한다. 서비스워커가 오프라인용으로도 보관한다. */
export const loadFullFont = () =>
  (fontPromise ??= fetch(FONT_URL).then((r) => {
    if (!r.ok) throw new Error('한글 폰트를 불러오지 못했습니다.');
    return r.arrayBuffer();
  }));

/**
 * 원본 폰트를 가져오는 방법을 갈아끼운다 (useHarfbuzz 와 같은 이유).
 * Node 테스트에서 저장·인쇄 경로를 통째로 돌려보기 위해 필요하다.
 */
export function useFullFont(loader) {
  fontPromise = loader();
}

/**
 * @param {ArrayBuffer|Uint8Array} originalFont
 * @param {string} text 남길 글자들
 * @returns {Promise<Uint8Array>} 잘라낸 TTF
 */
export async function subsetFont(originalFont, text) {
  const hb = await loadHarfbuzz();
  const source = originalFont instanceof Uint8Array ? originalFont : new Uint8Array(originalFont);

  const input = hb.hb_subset_input_create_or_fail();
  if (input === 0) throw new Error('harfbuzz 입력 생성 실패');

  const fontBuffer = hb.malloc(source.byteLength);
  // WASM 메모리는 커질 때 buffer 가 새로 잡히므로 매번 새로 뷰를 만들어야 한다
  new Uint8Array(hb.memory.buffer).set(source, fontBuffer);

  const blob = hb.hb_blob_create(fontBuffer, source.byteLength, 2 /* WRITABLE */, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);

  // OpenType 레이아웃 기능(GSUB/GPOS)을 통째로 뺀다.
  //
  // ⚠ 이걸 남겨두면 안 된다. 한글 사이의 공백이 GSUB 로 다른 글리프(전각 공백류)로 바뀌는데,
  // pdf-lib 이 그 글리프의 폭을 /W 배열에 넣지 못해 기본폭 1em 이 적용된다.
  // 그러면 저장한 PDF에서 띄어쓰기가 한 글자만큼 벌어지고 줄바꿈 계산도 어긋난다.
  // 기능을 빼면 공백이 원래 글리프(폭 220)로 남아 화면과 저장 결과가 일치한다.
  // 대신 커닝·합자를 잃지만, 한글 문서에서는 거의 영향이 없다.
  const layoutFeatures = hb.hb_subset_input_set(input, 6 /* LAYOUT_FEATURE_TAG */);
  hb.hb_set_clear(layoutFeatures);

  const unicodes = hb.hb_subset_input_unicode_set(input);
  for (const ch of text) hb.hb_set_add(unicodes, ch.codePointAt(0));

  let subsetFace;
  try {
    subsetFace = hb.hb_subset_or_fail(face, input);
    if (subsetFace === 0) throw new Error('harfbuzz 서브셋 실패 (폰트가 손상되었을 수 있습니다)');
  } finally {
    hb.hb_subset_input_destroy(input);
  }

  const result = hb.hb_face_reference_blob(subsetFace);
  const offset = hb.hb_blob_get_data(result, 0);
  const length = hb.hb_blob_get_length(result);

  let out;
  try {
    if (length === 0) throw new Error('서브셋 결과가 비어 있습니다');
    // WASM 메모리는 재사용되므로 반드시 복사해서 내보낸다
    out = new Uint8Array(new Uint8Array(hb.memory.buffer).subarray(offset, offset + length));
  } finally {
    hb.hb_blob_destroy(result);
    hb.hb_face_destroy(subsetFace);
    hb.hb_face_destroy(face);
    hb.free(fontBuffer);
  }
  return out;
}

/**
 * 항상 넣어 두는 최소한의 글자.
 *
 * 쓴 글자만 넣는 게 원칙이다 — 라틴 문자는 글자당 1KB 가까이 붙어서
 * 알파벳 전체를 넣으면 안 쓰는데도 100KB가 늘어난다.
 * 여기 있는 것은 줄바꿈에 쓰이는 공백과, draw.js 가 없는 글자를 대신 그릴 때
 * 쓰는 대체 글자들이다 (이게 빠지면 대체한 자리가 빈칸이 된다).
 */
const BASE_CHARS = ' ×√→·?';

const cache = new Map(); // 글자집합 → 잘라낸 폰트

/** 이 글자들을 담은 서브셋 폰트를 돌려준다 (같은 글자집합이면 재사용) */
export async function subsetFor(text) {
  const chars = [...new Set(BASE_CHARS + String(text ?? ''))].sort().join('');
  if (cache.has(chars)) return cache.get(chars);

  const promise = subsetFont(await loadFullFont(), chars).catch((e) => {
    cache.delete(chars);
    throw e;
  });
  cache.set(chars, promise);
  return promise;
}

/** 폰트를 미리 받아둔다 (저장할 때 10MB를 기다리지 않도록) */
export function warmUp() {
  loadFullFont().catch(() => {});
  loadHarfbuzz().catch(() => {});
}
