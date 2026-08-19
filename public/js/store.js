/** 전역 상태 — 로그인 사용자, 미결 건수, 캐시된 조직도. */
import { api } from './api.js';

export const store = {
  user: null,
  stats: { inbox: 0, drafted: 0, referred: 0, pending: 0 },
  users: null, // 결재선 선택용 캐시
  departments: null,
};

const listeners = new Set();
export const onChange = (fn) => (listeners.add(fn), () => listeners.delete(fn));
const emit = () => listeners.forEach((fn) => fn(store));

export async function loadSession() {
  const { user } = await api.get('/api/auth/me');
  store.user = user;
  emit();
  return user;
}

export function setUser(user) {
  store.user = user;
  store.users = null; // 사용자가 바뀌면 캐시를 버린다
  store.departments = null;
  emit();
}

export async function refreshStats() {
  if (!store.user) return;
  try {
    store.stats = await api.get('/api/documents/stats');
    emit();
  } catch {
    /* 뱃지는 실패해도 앱 사용을 막지 않는다 */
  }
}

/** 조직도 + 사용자 목록 (결재선 지정에서 자주 쓰므로 캐시) */
export async function loadOrg({ force = false } = {}) {
  if (!force && store.users && store.departments) {
    return { users: store.users, departments: store.departments };
  }
  const [{ users }, depts] = await Promise.all([
    api.get('/api/users'),
    api.get('/api/departments'),
  ]);
  store.users = users;
  store.departments = depts;
  emit();
  return { users, departments: depts };
}

export const isAdmin = () => store.user?.role === 'admin';
export const me = () => store.user;
