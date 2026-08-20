/**
 * 실행 취소 / 다시 실행.
 *
 * 한 걸음마다 "그때의 문서 상태"를 통째로 담아 둔다. 부분 되돌리기보다 훨씬 덜 틀린다.
 * 상태에는 주석뿐 아니라 PDF 바이트도 들어가므로, 페이지를 지우거나 순서를 바꾼 것도
 * 되돌릴 수 있다.
 *
 * PDF 바이트는 복사하지 않고 참조만 담는다. 페이지 작업은 늘 새 배열을 만들어 내므로
 * 예전 배열은 그대로 살아 있고, 주석만 고칠 때는 같은 배열을 여러 걸음이 나눠 쓴다.
 * 그래서 실제로 메모리에 남는 사본은 "페이지를 바꾼 횟수"만큼뿐이다.
 */
const MAX_STEPS = 50;
const MAX_DOC_COPIES = 8; // 서로 다른 PDF 사본을 이만큼까지만 들고 있는다

export class History {
  /**
   * @param opts.snapshot 현재 상태를 담아내는 함수 (되돌릴 것은 복사해서 담아야 한다)
   * @param opts.restore  상태를 되돌리는 함수 (async 가능)
   * @param opts.isSame   두 상태가 같은지 (같으면 기록하지 않는다)
   */
  constructor({ snapshot, restore, isSame }) {
    this.snapshot = snapshot;
    this.restore = restore;
    this.isSame = isSame;
    this.past = [];
    this.future = [];
    this.current = snapshot();
    this.onChange = () => {};
  }

  /** 편집이 끝난 시점마다 부른다. 바뀐 게 없으면 아무 일도 하지 않는다. */
  commit() {
    const next = this.snapshot();
    if (this.isSame(next, this.current)) return false;

    this.past.push(this.current);
    this.current = next;
    this.future.length = 0; // 새 편집이 들어오면 다시 실행 기록은 버린다
    this._trim();
    this.onChange(this);
    return true;
  }

  async undo() {
    if (!this.past.length) return false;
    this.future.push(this.current);
    this.current = this.past.pop();
    await this.restore(this.current);
    this.onChange(this);
    return true;
  }

  async redo() {
    if (!this.future.length) return false;
    this.past.push(this.current);
    this.current = this.future.pop();
    await this.restore(this.current);
    this.onChange(this);
    return true;
  }

  /** 새 파일을 열거나 저장했을 때처럼 기록을 비운다 */
  reset() {
    this.past.length = 0;
    this.future.length = 0;
    this.current = this.snapshot();
    this.onChange(this);
  }

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }

  /**
   * 오래된 기록을 버린다.
   * 걸음 수뿐 아니라 "서로 다른 PDF 사본 수"도 제한한다. 큰 파일에서 페이지 작업을
   * 여러 번 하면 사본이 쌓여 메모리를 크게 먹기 때문이다.
   */
  _trim() {
    while (this.past.length > MAX_STEPS) this.past.shift();

    const copies = new Set([this.current.bytes, ...this.past.map((s) => s.bytes)]);
    while (copies.size > MAX_DOC_COPIES && this.past.length > 1) {
      const dropped = this.past.shift();
      if (!this.past.some((s) => s.bytes === dropped.bytes) && this.current.bytes !== dropped.bytes) {
        copies.delete(dropped.bytes);
      }
    }
  }
}
