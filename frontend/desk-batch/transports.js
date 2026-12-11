// 北坡 / 山脊详图的真实图片传输协调器。
// 同一张图在同一页面会话内只创建一个 Image、只发出一次实际请求；
// 后到的复跑项“已受理并等待同一张图”，挂到同一条传输上。
// 首发方（哪个复跑项、哪位值班人）一旦记录就不可被后续参与方覆盖。

import { SEGMENTS, isPngPath, nowISO, uuid } from './store.js';

const urlCache = new Map();

async function resolveImageUrl(key) {
  if (!urlCache.has(key)) {
    urlCache.set(key, (async () => {
      const segment = await SEGMENTS[key].loadModule();
      return segment.chart;
    })());
  }
  return urlCache.get(key);
}

function resourceTimingFor(url, afterPerfStart) {
  const absolute = new URL(url, location.href).href;
  const entries = performance.getEntriesByType('resource')
    .filter(entry => entry.name === absolute && entry.startTime >= afterPerfStart - 8);
  return entries[entries.length - 1] ?? null;
}

export class TransportCoordinator {
  constructor({ onTransportUpdate } = {}) {
    this.active = new Map(); // key -> { record, image }
    this.sequence = 0;
    this.onTransportUpdate = onTransportUpdate ?? (() => {});
  }

  has(key) {
    return this.active.has(key);
  }

  /**
   * 取得一张详图。
   * @returns {Promise<{transport: object, shared: boolean, url: string, path: string}>}
   */
  async acquire({ key, itemId, itemLabel, party, claimId = null }) {
    const url = await resolveImageUrl(key);
    const path = new URL(url, location.href).pathname;
    const existing = this.active.get(key);

    if (existing) {
      const transport = existing.record;
      if (!transport.participantItemIds.includes(itemId)) {
        transport.participantItemIds.push(itemId);
      }
      if (claimId && !transport.claimIds.includes(claimId)) transport.claimIds.push(claimId);
      this.onTransportUpdate({ type: 'joined', transport });
      return { transport, shared: true, url, path };
    }

    this.sequence += 1;
    const perfStart = performance.now();
    const transport = {
      id: uuid(),
      key,
      section: SEGMENTS[key].section,
      url,
      path,
      seq: this.sequence,
      status: 'requested', // requested | loaded | error
      requestedAt: nowISO(),
      loadedAt: null,
      // 真实首发请求的一方，固定为第一个发起者
      requestedByItemId: itemId,
      requestedByLabel: itemLabel,
      requestedByParty: party,
      claimId,
      claimIds: claimId ? [claimId] : [],
      participantItemIds: [itemId],
      bytes: null,
      durationMs: null,
      blocked: false,
    };

    const image = new Image();
    image.alt = `${SEGMENTS[key].section}高程详图`;
    image.decoding = 'async';

    image.addEventListener('load', () => {
      transport.status = 'loaded';
      transport.loadedAt = nowISO();
      const timing = resourceTimingFor(url, perfStart);
      if (timing) {
        transport.durationMs = Math.round(timing.duration);
        if (typeof timing.transferSize === 'number' && timing.transferSize > 0) {
          transport.bytes = timing.transferSize;
        }
      }
      this.onTransportUpdate({ type: 'loaded', transport });
    });
    image.addEventListener('error', () => {
      transport.status = 'error';
      transport.loadedAt = nowISO();
      this.onTransportUpdate({ type: 'error', transport });
    });

    // 赋值 src 的瞬间浏览器发出实际图片请求；在此之前任何界面打开都不会触达图片。
    image.src = url;
    this.active.set(key, { record: transport, image });
    this.onTransportUpdate({ type: 'requested', transport });
    return { transport, shared: false, url, path };
  }
}

/**
 * 观察页面上所有真实 <img> PNG 传输（包括通过“沿线剖面”手动打开的详图），
 * 供“实际传输回查”使用。buffered 会补放本页此前已经发生的图片请求。
 */
export function startImageObserver(onRows) {
  if (!PerformanceObserver.supportedEntryTypes?.includes('resource')) return null;
  const seen = new Set();
  const observer = new PerformanceObserver(list => {
    const rows = [];
    for (const entry of list.getEntries()) {
      if (entry.initiatorType !== 'img') continue;
      const path = new URL(entry.name).pathname;
      if (!isPngPath(path)) continue;
      const dedupeKey = `${entry.name}@${Math.round(entry.startTime * 1000)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      rows.push({
        dedupeKey,
        id: uuid(),
        source: 'page-observer',
        section: path.includes('north') ? '北坡' : path.includes('ridge') ? '山脊' : path.includes('valley') ? '东谷' : '其他',
        path,
        url: entry.name,
        bytes: typeof entry.transferSize === 'number' ? entry.transferSize : null,
        durationMs: Math.round(entry.duration),
        at: nowISO(),
      });
    }
    if (rows.length) onRows(rows);
  });
  observer.observe({ type: 'resource', buffered: true });
  return observer;
}

/** 汇总所有可回查的真实图片传输：批量台账 + 页面实测 + 保存测量里的 img 资源。 */
export function collectTransportRows({ session, observed, measurements }) {
  const rows = [];
  for (const transport of session?.transports ?? []) {
    rows.push({
      id: `batch-${transport.id}`,
      source: 'batch',
      sourceLabel: '批量复跑台账',
      section: transport.section,
      path: transport.path,
      status: transport.status,
      bytes: transport.bytes,
      seq: transport.seq,
      requestedAt: transport.requestedAt,
      requesterText: `${transport.requestedByLabel} · ${transport.requestedByParty}（首发）`,
      participants: transport.participantItemIds.length,
    });
  }
  for (const row of observed ?? []) {
    rows.push({
      id: row.id,
      source: 'observed',
      sourceLabel: '本页实测传输',
      section: row.section,
      path: row.path,
      status: 'loaded',
      bytes: row.bytes,
      requestedAt: row.at,
      requesterText: '页面图片请求',
    });
  }
  for (const record of measurements ?? []) {
    for (const resource of record.resources ?? []) {
      // 只认 initiatorType=img 的真实图片；同名的 ?import JS 桩不是图片下载。
      if (resource.kind !== 'img' || !isPngPath(resource.path)) continue;
      rows.push({
        id: `saved-${record.id}-${resource.path}-${resource.startedAt}`,
        source: 'saved',
        sourceLabel: `保存测量 ${short(record.id)}`,
        section: resource.path.includes('north') ? '北坡' : resource.path.includes('ridge') ? '山脊' : resource.path.includes('valley') ? '东谷' : '其他',
        path: resource.path,
        status: 'loaded',
        bytes: resource.bytes,
        requestedAt: record.createdAt ?? null,
        requesterText: `保存测量 ${short(record.id)}（保存时实测）`,
      });
    }
  }
  return rows;
}

function short(id) {
  return String(id ?? '').replace(/-/g, '').slice(0, 8);
}
