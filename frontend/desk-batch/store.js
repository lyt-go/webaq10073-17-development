// 批量复跑的本地数据层：会话、回执、页面实测图片传输、领域派生规则。
// 所有状态都落在 localStorage，刷新后回执仍可独立阅读。

export const SESSION_KEY = 'bundle-audit-desk:batch-session-v1';
export const RECEIPTS_KEY = 'bundle-audit-desk:batch-receipts-v1';
export const OBSERVED_KEY = 'bundle-audit-desk:image-transports-v1';
export const ACTOR_KEY = 'bundle-audit-desk:batch-actor';

export const DUTY_OFFICERS = ['值班人甲', '值班人乙', '值班人丙'];

export const SEGMENTS = {
  north: {
    key: 'north',
    section: '北坡',
    order: 0,
    fileHint: 'north.png',
    loadModule: () => import('../desk-segments/north.js'),
  },
  ridge: {
    key: 'ridge',
    section: '山脊',
    order: 1,
    fileHint: 'ridge.png',
    loadModule: () => import('../desk-segments/ridge.js'),
  },
  valley: {
    key: 'valley',
    section: '东谷',
    order: 2,
    fileHint: 'valley.png',
    loadModule: () => import('../desk-segments/valley.js'),
  },
};

export const SECTION_TO_KEY = {
  北坡: 'north',
  山脊: 'ridge',
  东谷: 'valley',
};

export function uuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // 非安全上下文（如以普通 http 主机名访问）下的兜底 v4 UUID。
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function nowISO() {
  return new Date().toISOString();
}

export function shortId(id) {
  return String(id ?? '').replace(/-/g, '').slice(0, 8);
}

export function timeLabel(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = value => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function dateTimeLabel(iso) {
  if (!iso) return '时间未知';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function readJSON(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    return value === null || value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

export function writeJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function loadSession() {
  const session = readJSON(SESSION_KEY, null);
  return session && typeof session === 'object' && Array.isArray(session.items) ? session : null;
}

export function saveSession(session) {
  writeJSON(SESSION_KEY, session);
}

export function clearActiveSession() {
  localStorage.removeItem(SESSION_KEY);
}

export function loadReceipts() {
  const list = readJSON(RECEIPTS_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function saveReceipts(list) {
  writeJSON(RECEIPTS_KEY, list);
}

export function upsertReceipt(receipt) {
  const list = loadReceipts();
  const index = list.findIndex(item => item.id === receipt.id);
  if (index >= 0) list[index] = receipt;
  else list.push(receipt);
  list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  saveReceipts(list);
  return receipt;
}

export function loadObservedTransports() {
  const list = readJSON(OBSERVED_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function addObservedTransports(rows) {
  const existing = loadObservedTransports();
  const seen = new Set(existing.map(row => row.dedupeKey));
  let changed = false;
  for (const row of rows) {
    if (!row.dedupeKey || seen.has(row.dedupeKey)) continue;
    seen.add(row.dedupeKey);
    existing.push(row);
    changed = true;
  }
  if (changed) writeJSON(OBSERVED_KEY, existing.slice(-200));
  return existing;
}

export function currentActor() {
  return localStorage.getItem(ACTOR_KEY) || DUTY_OFFICERS[0];
}

export function persistActor(name) {
  if (name) localStorage.setItem(ACTOR_KEY, name);
}

/**
 * 一条保存测量需要在批量复跑中实际取得的详图传输。
 * 以保存时真正打开过的“高程详图”为准；若数据里只有路段概要，
 * 则按出现过的剖面兜底，保证“一轮包括北坡与山脊 / 另一轮只包括北坡”可被识别。
 */
export function neededImageKeys(record) {
  const detailed = [];
  for (const view of record?.views ?? []) {
    if (view?.view === '高程详图' && SECTION_TO_KEY[view.section]) {
      const key = SECTION_TO_KEY[view.section];
      if (!detailed.includes(key)) detailed.push(key);
    }
  }
  if (detailed.length) {
    return detailed.sort((a, b) => SEGMENTS[a].order - SEGMENTS[b].order);
  }
  const fallback = [];
  for (const view of record?.views ?? []) {
    const key = SECTION_TO_KEY[view?.section];
    if (key && !fallback.includes(key)) fallback.push(key);
  }
  return fallback.sort((a, b) => SEGMENTS[a].order - SEGMENTS[b].order);
}

export function roundLabelFor(record) {
  const names = neededImageKeys(record).map(key => SEGMENTS[key].section);
  if (!names.length) return '未记录详图剖面';
  return names.join(' + ');
}

/** 存储顺序是最新保存在前；批量组按保存的先后（原记录在前）排列。 */
export function chronologicalRecords(records) {
  const list = [...records];
  if (list.length && list.every(record => record?.createdAt)) {
    return list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }
  return list.reverse();
}

/** 冻结“保存时的原测量”快照，回执刷新后仍指向当时的数据。 */
export function snapshotMeasurement(record) {
  return JSON.parse(JSON.stringify({
    id: record.id,
    previousId: record.previousId ?? null,
    createdAt: record.createdAt ?? null,
    viewport: record.viewport ?? '',
    views: Array.isArray(record.views) ? record.views : [],
    resources: Array.isArray(record.resources) ? record.resources : [],
    shiftScore: typeof record.shiftScore === 'number' ? record.shiftScore : 0,
  }));
}

export function isPngPath(pathOrUrl) {
  try {
    const path = pathOrUrl.startsWith('http') ? new URL(pathOrUrl).pathname : pathOrUrl.split('?')[0];
    return /\.png$/i.test(path);
  } catch {
    return /\.png$/i.test(String(pathOrUrl).split('?')[0]);
  }
}
