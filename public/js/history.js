/**
 * 실행 취소 / 다시 실행.
 *
 * 주석 목록 전체를 통째로 스냅샷으로 남기는 단순한 방식이다.
 * 주석이 수백 개라도 JSON 복사는 순식간이고, 부분 되돌리기보다 훨씬 덜 틀린다.
 */
const MAX_STEPS = 60;

export class History {
  /**
   * @param {() => any} snapshot 현재 상태를 뽑아내는 함수
   * @param {(state:any) => void} restore 상태를 되돌리는 함수
   */
  constructor(snapshot, restore) {
    this.snapshot = snapshot;
    this.restore = restore;
    this.past = [];
    this.future = [];
    this.current = clone(snapshot());
    this.onChange = () => {};
  }

  /** 편집이 끝난 시점마다 부른다. 바뀐 게 없으면 아무 일도 하지 않는다. */
  commit(label = '') {
    const next = clone(this.snapshot());
    if (JSON.stringify(next) === JSON.stringify(this.current)) return false;

    this.past.push({ state: this.current, label });
    if (this.past.length > MAX_STEPS) this.past.shift();
    this.current = next;
    this.future.length = 0; // 새 편집이 들어오면 다시 실행 기록은 버린다
    this.onChange(this);
    return true;
  }

  undo() {
    const entry = this.past.pop();
    if (!entry) return false;
    this.future.push({ state: this.current, label: entry.label });
    this.current = entry.state;
    this.restore(clone(this.current));
    this.onChange(this);
    return true;
  }

  redo() {
    const entry = this.future.pop();
    if (!entry) return false;
    this.past.push({ state: this.current, label: entry.label });
    this.current = entry.state;
    this.restore(clone(this.current));
    this.onChange(this);
    return true;
  }

  /** 새 파일을 열었을 때처럼 기록을 통째로 비운다 */
  reset() {
    this.past.length = 0;
    this.future.length = 0;
    this.current = clone(this.snapshot());
    this.onChange(this);
  }

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  /** 마지막으로 저장한 뒤 바뀐 것이 있는가 */
  get depth() {
    return this.past.length;
  }
}

const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
