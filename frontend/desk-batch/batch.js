// 批量复跑工作台：勾选两条已保存测量 → 建立批量组 → 共享北坡传输 →
// 撤项 / 山脊领取与拦截 / 北坡结果“原领取接收”或“交接给接手值班人” →
// 每条复跑生成可独立确认、刷新后仍可回查的回执。

import { loadRecords } from '../desk-measurements.js';
import {
  DUTY_OFFICERS,
  addObservedTransports,
  chronologicalRecords,
  clearActiveSession,
  currentActor,
  dateTimeLabel,
  loadObservedTransports,
  loadReceipts,
  loadSession,
  neededImageKeys,
  nowISO,
  persistActor,
  roundLabelFor,
  saveSession,
  shortId,
  snapshotMeasurement,
  timeLabel,
  upsertReceipt,
  uuid,
} from './store.js';
import { TransportCoordinator, collectTransportRows, startImageObserver } from './transports.js';

const panel = document.querySelector('#batch-panel');
const receiptsHost = document.querySelector('#batch-receipts');
const entryButton = document.querySelector('#batch-open');
const entryStatus = document.querySelector('#batch-entry-status');

let session = loadSession();
let observed = loadObservedTransports();
let actor = currentActor();
let coordinator = new TransportCoordinator({ onTransportUpdate: handleTransportUpdate });
let lastStatus = '';

/* ---------------------------------- 工具 ---------------------------------- */

function h(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  const { className, text, attrs = {}, dataset = {}, props = {}, on = {} } = options ?? {};
  if (className) node.className = className;
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(key, value === true ? '' : String(value));
  }
  Object.assign(node.dataset, dataset);
  for (const [eventName, handler] of Object.entries(on)) {
    node.addEventListener(eventName, handler);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === true) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  for (const [key, value] of Object.entries(props)) {
    try {
      node[key] = value;
    } catch {
      /* 某些属性只读，忽略 */
    }
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function esc(value) {
  return String(value ?? '');
}

function actorOptions(selected) {
  const names = new Set(DUTY_OFFICERS);
  for (const claim of session?.claims ?? []) names.add(claim.party);
  if (actor) names.add(actor);
  return [...names].map(name => h('option', { props: { value: name, selected: name === selected } }, name));
}

function pushEvent(text, { itemId = null, tone = 'info' } = {}) {
  if (!session) return;
  session.events.push({ id: uuid(), at: nowISO(), text, itemId, tone });
  lastStatus = text;
}

function commit() {
  if (session) saveSession(session);
  renderPanel();
  renderReceipts();
  if (entryStatus) {
    const count = loadReceipts().length;
    entryStatus.textContent = count ? `已保存 ${count} 份批量复跑回执（刷新后仍可查看）` : '';
  }
  window.dispatchEvent(new CustomEvent('desk-batch-updated', { detail: { session, receipts: loadReceipts() } }));
}

/* --------------------------------- 回执 ---------------------------------- */

function transportById(id) {
  return session?.transports.find(item => item.id === id) ?? null;
}

function claimById(id) {
  return session?.claims.find(item => item.id === id) ?? null;
}

function handoverById(id) {
  return session?.handovers.find(item => item.id === id) ?? null;
}

function buildReceipt(item, verdict, extras = {}) {
  const receiptId = item.receiptId ?? uuid();
  const northTransport = item.north?.transportId ? transportById(item.north.transportId) : null;
  const ridgeClaim = item.ridge?.claimId ? claimById(item.ridge.claimId) : null;
  const ridgeTransport = ridgeClaim?.transportId ? transportById(ridgeClaim.transportId) : null;
  const handover = extras.handoverId ? handoverById(extras.handoverId) : null;

  const north = northTransport
    ? {
        transportId: northTransport.id,
        code: shortId(northTransport.id),
        key: northTransport.key,
        section: northTransport.section,
        path: northTransport.path,
        url: northTransport.url,
        seq: northTransport.seq,
        status: northTransport.status,
        bytes: northTransport.bytes,
        requestedAt: northTransport.requestedAt,
        role: item.north.role ?? null, // requester（首发）| participant（共享等待）
        actualRequesterItemId: northTransport.requestedByItemId,
        actualRequesterLabel: northTransport.requestedByLabel,
        actualRequesterParty: northTransport.requestedByParty,
        participantCount: northTransport.participantItemIds.length,
        receivedVia: item.north.receivedVia ?? null, // original-claim | handover
        confirmedBy: item.north.confirmedBy ?? null,
        confirmedAt: item.north.confirmedAt ?? null,
      }
    : null;

  const ridge = ridgeClaim
    ? {
        claimId: ridgeClaim.id,
        code: shortId(ridgeClaim.id),
        party: ridgeClaim.party,
        status: ridgeClaim.status,
        claimedAt: ridgeClaim.claimedAt,
        withdrawnAt: ridgeClaim.withdrawnAt ?? null,
        withdrawReason: ridgeClaim.withdrawReason ?? '',
        blockedAttempts: ridgeClaim.blockedAttempts ?? [],
        transport: ridgeTransport
          ? { code: shortId(ridgeTransport.id), path: ridgeTransport.path, status: ridgeTransport.status, bytes: ridgeTransport.bytes, requestedByParty: ridgeTransport.requestedByParty }
          : null,
      }
    : null;

  return {
    id: receiptId,
    code: `HJ-${shortId(receiptId)}`.toUpperCase(),
    sessionId: session.id,
    itemId: item.id,
    itemSeq: item.seq,
    itemLabel: item.label,
    roundLabel: item.roundLabel,
    verdict, // success | withdrawn
    title: `批量复跑交接回执 · ${item.label}（${item.roundLabel}）`,
    createdAt: item.receiptCreatedAt ?? nowISO(),
    updatedAt: nowISO(),
    removed: Boolean(item.removed),
    sourceMeasurement: item.sourceSnapshot,
    north,
    ridge,
    handover: handover
      ? { id: handover.id, fromParty: handover.fromParty, toParty: handover.toParty, status: handover.status, createdAt: handover.createdAt, confirmedAt: handover.confirmedAt ?? null }
      : null,
    timeline: session.events.map(event => ({ ...event })),
  };
}

function issueReceipt(item, verdict, extras) {
  const receipt = buildReceipt(item, verdict, extras);
  item.receiptId = receipt.id;
  item.receiptCode = receipt.code;
  if (!item.receiptCreatedAt) item.receiptCreatedAt = receipt.createdAt;
  upsertReceipt(receipt);
  return receipt;
}

/** 传输状态或领取状态变化后，把已签发回执里的快照刷新到最新（回执 id 与签发时间不变）。 */
function refreshReceiptSnapshots() {
  if (!session) return;
  for (const item of session.items) {
    if (!item.receiptId) continue;
    const verdict = item.status === 'completed' ? 'success' : 'withdrawn';
    const receipt = buildReceipt(item, verdict, { handoverId: item.north?.handoverId ?? null });
    receipt.id = item.receiptId;
    receipt.code = item.receiptCode || receipt.code;
    receipt.createdAt = item.receiptCreatedAt || receipt.createdAt;
    upsertReceipt(receipt);
  }
}

/* -------------------------------- 业务动作 -------------------------------- */

function openAssignment() {
  if (!panel) return;
  panel.hidden = false;
  renderPanel();
}

function closePanel() {
  if (panel) panel.hidden = true;
}

function setActor(name) {
  if (!name) return;
  actor = name;
  persistActor(name);
  renderPanel();
}

function startBatch(selectedIds) {
  const records = chronologicalRecords(loadRecords());
  let chosen;
  if (Array.isArray(selectedIds)) {
    chosen = records.filter(record => selectedIds.includes(record.id));
  } else {
    const checked = [...panel.querySelectorAll('input[data-pick]:checked')].map(input => input.value);
    chosen = records.filter(record => checked.includes(record.id));
  }
  if (!chosen.length) {
    if (entryStatus) entryStatus.textContent = '请至少勾选一条已保存测量';
    return null;
  }

  session = {
    id: uuid(),
    createdAt: nowISO(),
    actor,
    status: 'running',
    items: [],
    transports: [],
    claims: [],
    handovers: [],
    events: [],
  };

  session.items = chosen.map((record, index) => {
    const seq = index + 1;
    return {
      id: uuid(),
      seq,
      label: `第 ${seq} 条`,
      measurementId: record.id,
      sourceSnapshot: snapshotMeasurement(record),
      roundLabel: roundLabelFor(record),
      needs: neededImageKeys(record),
      status: 'queued',
      removed: false,
      removedAt: null,
      removedBy: null,
      north: { state: 'none', transportId: null, role: null, receivedVia: null, confirmedBy: null, confirmedAt: null, handoverId: null, transportStatus: null },
      ridge: { state: 'none', claimId: null, transportId: null },
      receiptId: null,
      receiptCode: null,
      receiptCreatedAt: null,
      completedAt: null,
    };
  });

  pushEvent(`批量组已建立，一次纳入 ${session.items.length} 条复跑：${session.items.map(item => `${item.label}（${item.roundLabel}）`).join('、')}；当班值班人 ${actor}。`);
  pushEvent('打开批量分配与勾选阶段没有下载详图；开始执行后才会发出图片请求。');
  saveSession(session);
  commit();
  void runNorthPhase();
  return session;
}

async function runNorthPhase() {
  if (!session) return;
  const northItems = session.items.filter(item => item.needs.includes('north') && !item.removed);
  for (const item of northItems) {
    if (!session || item.removed) continue;
    try {
      const result = await coordinator.acquire({
        key: 'north',
        itemId: item.id,
        itemLabel: item.label,
        party: session.actor,
      });
      if (!session) return;
      const transport = result.transport;
      item.north.transportId = transport.id;
      item.north.transportStatus = transport.status;
      if (result.shared) {
        item.north.role = 'participant';
        item.north.state = 'accepted-waiting';
        item.status = 'north-waiting';
        pushEvent(`${item.label} 的北坡已受理，等待同一张图：传输 ${shortId(transport.id)}（${transport.path}）已由 ${northRequesterLabel(transport)} 首发，本项不另发请求。`, { itemId: item.id, tone: 'wait' });
      } else {
        item.north.role = 'requester';
        item.north.state = 'requested';
        item.status = 'north-requested';
        pushEvent(`${item.label} 已实际发出北坡图片请求：传输 ${shortId(transport.id)}（${transport.path}，请求序号 ${transport.seq}），发出方 ${item.label} · ${session.actor}。`, { itemId: item.id, tone: 'request' });
      }
      saveSession(session);
      renderPanel();
      renderReceipts();
    } catch (error) {
      pushEvent(`${item.label} 的北坡传输未能建立：${error?.message ?? error}`, { itemId: item.id, tone: 'error' });
      item.status = 'error';
      commit();
    }
  }
}

function northRequesterLabel(transport) {
  return `${transport.requestedByLabel} · ${transport.requestedByParty}`;
}

function removeItem(itemId) {
  const item = session?.items.find(candidate => candidate.id === itemId);
  if (!session || !item || item.removed) return;
  item.removed = true;
  item.removedAt = nowISO();
  item.removedBy = actor;
  item.status = 'withdrawn';
  pushEvent(`撤项：${item.label} 已从批量组撤下（操作人 ${actor}）。它已经实际发出的北坡请求与传输响应继续作为真实传输留痕，但不再作为本项的完成依据。`, { itemId: item.id, tone: 'withdraw' });

  for (const claim of session.claims.filter(claim => claim.itemId === item.id && claim.status === 'active')) {
    claim.status = 'withdrawn';
    claim.withdrawnAt = nowISO();
    claim.withdrawReason = `所属${item.label}已从批量组撤下，只领未发的山脊领取随之撤回`;
    if (item.ridge.claimId === claim.id) item.ridge.state = 'withdrawn-claim';
    pushEvent(`山脊领取 ${shortId(claim.id)}（${claim.party} 领取${item.label}山脊）原领取已查到撤回；该领取不能再发送图片请求。`, { itemId: item.id, tone: 'withdraw' });
  }

  if (!item.receiptId) issueReceipt(item, 'withdrawn');
  else refreshReceiptSnapshots();
  recomputeSessionStatus();
  commit();
}

function claimRidge(itemId) {
  const item = session?.items.find(candidate => candidate.id === itemId);
  if (!session || !item || !item.needs.includes('ridge')) return;
  const existing = session.claims.find(claim => claim.itemId === item.id && claim.section === '山脊');
  if (existing) {
    pushEvent(`${item.label} 的山脊已有领取记录 ${shortId(existing.id)}（${existing.party} · ${claimStatusText(existing.status)}）。`, { itemId: item.id });
    commit();
    return;
  }
  const withdrawnAt = item.removed ? nowISO() : null;
  const claim = {
    id: uuid(),
    itemId: item.id,
    section: '山脊',
    party: actor,
    status: item.removed ? 'withdrawn' : 'active',
    claimedAt: nowISO(),
    withdrawnAt,
    withdrawReason: item.removed ? '领取登记时该复跑项已撤下，领取直接记为撤回' : '',
    blockedAttempts: [],
    transportId: null,
  };
  session.claims.push(claim);
  item.ridge.claimId = claim.id;
  item.ridge.state = claim.status === 'active' ? 'claimed-unsent' : 'withdrawn-claim';
  pushEvent(
    `值班人 ${actor} 领取了${item.label} 的山脊任务（领取号 ${shortId(claim.id)}），尚未发出图片请求。` +
      (claim.status === 'withdrawn' ? ' 因该项已撤下，这条原领取同时登记为撤回，不能再发请求。' : ''),
    { itemId: item.id, tone: claim.status === 'withdrawn' ? 'withdraw' : 'claim' },
  );
  commit();
}

async function sendRidge(claimId) {
  const claim = claimById(claimId);
  if (!session || !claim) return { ok: false, reason: '领取记录不存在' };
  const item = session.items.find(candidate => candidate.id === claim.itemId);

  if (claim.status === 'sent' || claim.status === 'fulfilled') {
    return { ok: false, alreadySent: true, reason: '该山脊领取已经发出过图片请求，不能重复发送' };
  }

  if (claim.status !== 'active' || item?.removed) {
    if (claim.status === 'active') {
      claim.status = 'withdrawn';
      claim.withdrawnAt = nowISO();
      claim.withdrawReason = '所属复跑项已撤下';
    }
    const reason = '原领取已撤回，不能再发请求';
    claim.blockedAttempts.push({ at: nowISO(), party: actor, ok: false, reason });
    pushEvent(`拦截山脊发送尝试（领取 ${shortId(claim.id)}，${claim.party}）：${reason}；未产生任何图片请求。`, { itemId: claim.itemId, tone: 'block' });
    commit();
    return { ok: false, blocked: true, reason };
  }

  try {
    const result = await coordinator.acquire({
      key: 'ridge',
      itemId: item.id,
      itemLabel: item.label,
      party: claim.party,
      claimId: claim.id,
    });
    claim.status = 'sent';
    claim.transportId = result.transport.id;
    item.ridge.transportId = result.transport.id;
    item.ridge.state = 'sent';
    pushEvent(`值班人 ${claim.party} 就 ${item.label} 的山脊实际发出图片请求：${result.path}（传输 ${shortId(result.transport.id)}）。`, { itemId: item.id, tone: 'request' });
    commit();
    return { ok: true, transportId: result.transport.id, shared: result.shared };
  } catch (error) {
    pushEvent(`山脊图片请求失败：${error?.message ?? error}`, { itemId: item.id, tone: 'error' });
    commit();
    return { ok: false, reason: String(error?.message ?? error) };
  }
}

function receiveOriginal(itemId) {
  const item = session?.items.find(candidate => candidate.id === itemId);
  if (!session || !item || item.removed || item.status === 'completed') return;
  const transport = item.north?.transportId ? transportById(item.north.transportId) : null;
  if (!transport || transport.status !== 'loaded') {
    pushEvent(`${item.label} 的北坡响应尚未返回，暂时不能接收。`, { itemId: item.id, tone: 'warn' });
    commit();
    return;
  }
  item.status = 'completed';
  item.completedAt = nowISO();
  item.north.state = 'completed';
  item.north.receivedVia = 'original-claim';
  item.north.confirmedBy = actor;
  item.north.confirmedAt = nowISO();
  issueReceipt(item, 'success');
  pushEvent(
    `${item.label} 从原领取接收北坡结果并完成交接（确认值班人 ${actor}）：采用传输 ${shortId(transport.id)}（${transport.path}）；该传输真实的首发请求方是 ${northRequesterLabel(transport)}${transport.requestedByItemId === item.id ? '（本项首发）' : '（由已撤的组内第一条先发，本项共享等待）'}。`,
    { itemId: item.id, tone: 'success' },
  );
  recomputeSessionStatus();
  commit();
}

function offerHandover(itemId) {
  const item = session?.items.find(candidate => candidate.id === itemId);
  if (!session || !item || item.removed || item.status === 'completed') return;
  const transport = item.north?.transportId ? transportById(item.north.transportId) : null;
  if (!transport || transport.status !== 'loaded') {
    pushEvent(`${item.label} 的北坡响应尚未返回，还不能交接。`, { itemId: item.id, tone: 'warn' });
    commit();
    return;
  }
  const targetSelect = panel.querySelector(`[data-handover-target="${item.id}"]`);
  const toParty = targetSelect?.value || defaultHandoverTarget(item);
  const handover = {
    id: uuid(),
    itemId: item.id,
    fromParty: actor,
    toParty,
    status: 'offered',
    createdAt: nowISO(),
    confirmedAt: null,
  };
  session.handovers.push(handover);
  item.north.handoverId = handover.id;
  item.status = 'handover-offered';
  pushEvent(`明确交接：${item.label} 的北坡结果交给已经接手本批任务的值班人 ${toParty} 继续，等待其确认；北坡传输的真实首发方仍记录为 ${northRequesterLabel(transport)}，不因交接改变。`, { itemId: item.id, tone: 'handover' });
  commit();
}

function confirmHandover(handoverId) {
  const handover = handoverById(handoverId);
  if (!session || !handover || handover.status === 'confirmed') return;
  const item = session.items.find(candidate => candidate.id === handover.itemId);
  if (!item || item.removed) return;
  handover.status = 'confirmed';
  handover.confirmedAt = nowISO();
  item.status = 'completed';
  item.completedAt = nowISO();
  item.north.state = 'completed';
  item.north.receivedVia = 'handover';
  item.north.confirmedBy = handover.toParty;
  item.north.confirmedAt = nowISO();
  issueReceipt(item, 'success', { handoverId: handover.id });
  const transport = transportById(item.north.transportId);
  pushEvent(`值班人 ${handover.toParty} 确认接手并完成 ${item.label} 的交接，本笔复跑成功；采用北坡传输 ${transport ? `${shortId(transport.id)}（${transport.path}）` : '—'}，实际发出请求的一方仍是 ${transport ? northRequesterLabel(transport) : '—'}。`, { itemId: item.id, tone: 'success' });
  recomputeSessionStatus();
  commit();
}

function defaultHandoverTarget(item) {
  // 优先：本项自己的山脊领取人；否则取本批中已经领取过山脊任务的值班人
  // （即叙事里“已经接手的值班人”，通常是撤项第一条山脊的领取人）。
  const own = session.claims.find(claim => claim.itemId === item?.id && claim.section === '山脊');
  if (own) return own.party;
  const ridgeClaimer = session.claims.find(claim => claim.section === '山脊');
  if (ridgeClaimer) return ridgeClaimer.party;
  const other = DUTY_OFFICERS.find(name => name !== actor);
  return other ?? DUTY_OFFICERS[1];
}

function recomputeSessionStatus() {
  if (!session) return;
  const allTerminal = session.items.every(item => item.status === 'completed' || item.status === 'withdrawn');
  session.status = allTerminal ? 'finished' : 'running';
}

function newBatch() {
  session = null;
  coordinator = new TransportCoordinator({ onTransportUpdate: handleTransportUpdate });
  lastStatus = '';
  clearActiveSession();
  panel.hidden = false;
  renderPanel();
  renderReceipts();
}

/* ---------------------------- 传输事件回调 ------------------------------- */

function handleTransportUpdate({ type, transport }) {
  if (!session) return;
  const index = session.transports.findIndex(item => item.id === transport.id);
  if (index >= 0) session.transports[index] = transport;
  else session.transports.push(transport);

  if (type === 'loaded' || type === 'error') {
    for (const item of session.items) {
      if (item.north?.transportId === transport.id) {
        item.north.transportStatus = transport.status;
        if (transport.status === 'loaded' && !item.removed && (item.north.state === 'requested' || item.north.state === 'accepted-waiting')) {
          item.north.state = 'ready';
          if (item.status !== 'handover-offered') item.status = 'north-ready';
        }
      }
      const claim = session.claims.find(candidate => candidate.transportId === transport.id);
      if (claim && transport.key === 'ridge') {
        claim.status = transport.status === 'loaded' ? 'fulfilled' : 'error';
        if (item.ridge?.claimId === claim.id) item.ridge.state = claim.status;
      }
    }
    if (transport.key === 'north') {
      const requesterItem = session.items.find(item => item.id === transport.requestedByItemId);
      pushEvent(
        `北坡响应${transport.status === 'loaded' ? '已返回' : '失败'}：${transport.path}${transport.bytes != null ? `，实测 ${transport.bytes} B` : ''}（传输 ${shortId(transport.id)}，首发 ${northRequesterLabel(transport)}）。` +
          (requesterItem?.removed ? ' 首发项已撤下：这条响应只是本来发生的传输回查，不会据此把已撤项补成成功。' : ''),
        { tone: transport.status === 'loaded' ? 'loaded' : 'error' },
      );
    } else if (transport.key === 'ridge') {
      pushEvent(`山脊响应${transport.status === 'loaded' ? '已返回' : '失败'}：${transport.path}${transport.bytes != null ? `，实测 ${transport.bytes} B` : ''}（传输 ${shortId(transport.id)}）。`, { tone: 'loaded' });
    }
    refreshReceiptSnapshots();
    recomputeSessionStatus();
  }
  saveSession(session);
  renderPanel();
  renderReceipts();
}

/* -------------------------------- 渲染 ----------------------------------- */

function claimStatusText(status) {
  return {
    active: '已领取 · 尚未发出请求',
    withdrawn: '原领取已撤回',
    sent: '已发出图片请求',
    fulfilled: '山脊响应已返回',
    error: '请求失败',
    blocked: '发送已拦截',
  }[status] ?? status;
}

function itemStatusText(item) {
  if (item.removed || item.status === 'withdrawn') return '已撤项';
  if (item.status === 'completed') return '交接成功';
  if (item.status === 'handover-offered') return '已交接 · 待确认';
  if (item.status === 'north-ready') return '北坡已返回 · 待接收';
  if (item.status === 'north-waiting') return '北坡已受理 · 等待同图';
  if (item.status === 'north-requested') return '北坡请求已实际发出';
  if (item.status === 'error') return '执行异常';
  return '待执行';
}

function badgeClassForItem(item) {
  if (item.removed || item.status === 'withdrawn') return 'badge badge-withdrawn';
  if (item.status === 'completed') return 'badge badge-success';
  if (item.status === 'handover-offered') return 'badge badge-handover';
  if (item.status.includes('north')) return 'badge badge-running';
  return 'badge badge-muted';
}

function renderActorSelect(dataAttr = 'data-actor-select') {
  return h('select', {
    attrs: { [dataAttr]: '', 'aria-label': '当前值班人' },
    dataset: { actorSelect: 'true' },
  }, actorOptions(actor));
}

function renderDraft() {
  const records = chronologicalRecords(loadRecords());
  const picked = new Set(session?.selectedIds ?? []);
  const pickInputs = records.map((record, index) => {
    const input = h('input', {
      attrs: { type: 'checkbox', name: 'batch-measurement', value: record.id, 'data-pick': '' },
      dataset: { testid: `batch-select-${record.id}` },
      props: { checked: picked.has(record.id) || picked.size === 0 },
    });
    const tag = h('span', { className: 'pick-tag' }, roundLabelFor(record));
    const title = h('strong', {}, `第 ${index + 1} 条 · ${roundLabelFor(record)}`);
    const meta = h('small', {}, `${record.viewport || '视口未记录'} · ${record.views?.length ?? 0} 次查看 · 保存于 ${dateTimeLabel(record.createdAt)} · 编号 ${shortId(record.id)}`);
    const sequence = h('span', { className: 'pick-sequence' }, (record.views ?? []).map(view => `${view.section}·${view.view}`).join(' → ') || '没有记录查看内容');
    const label = h('label', { className: 'pick-row' }, input, h('span', { className: 'pick-body' }, title, tag, meta, sequence));
    return h('li', {}, label);
  });

  const allInput = h('input', { attrs: { type: 'checkbox', 'data-pick-all': '' }, props: { checked: true } });
  const fieldset = h('fieldset', { className: 'pick-list' },
    h('legend', {}, '选择本次批量复跑的已保存测量（默认全选这两条）'),
    h('label', { className: 'pick-all-row' }, allInput, h('span', {}, '全选')),
    h('ul', { className: 'pick-rows' }, ...pickInputs),
  );

  const startButton = h('button', {
    className: 'btn-primary',
    attrs: { type: 'button', 'data-action': 'start-batch', 'data-testid': 'batch-start' },
    props: { disabled: records.length === 0 },
  }, '开始批量复跑');

  return h('div', { className: 'batch-assignment', dataset: { testid: 'batch-assignment' } },
    h('div', { className: 'batch-panel-head' },
      h('h3', {}, '批量分配界面'),
      h('p', { className: 'batch-panel-sub' }, '一次勾选两条已保存测量并指定当班值班人。打开本界面只读取保存记录，不会下载北坡或山脊详图。'),
    ),
    h('div', { className: 'actor-row' }, h('label', { className: 'actor-label' }, '当班值班人 ', renderActorSelect()), h('span', { className: 'actor-hint' }, '领取山脊、发出请求与确认交接都会记录到具体值班人')),
    records.length === 0
      ? h('p', { className: 'empty-hint' }, '还没有已保存测量。请先在上方“访问测量”里记录并保存：先保存含北坡与山脊的原记录，再用“按此记录复跑”另存一条只查看北坡图的复跑。')
      : fieldset,
    h('div', { className: 'draft-actions' }, startButton),
    h('p', { className: 'draft-hint' }, '执行按保存先后排序：含北坡+山脊的原记录为组内第一条；到达北坡时第一条实际发请求，第二条受理并等待同一张图，北坡详图全程至多一次实际下载。'),
  );
}

function renderClaim(item, claim) {
  const tone = claim.status === 'withdrawn' ? 'withdrawn' : claim.status === 'active' ? 'claim' : 'success';
  const badge = h('span', { className: `badge badge-${tone}`, dataset: { claimStatus: claim.status } }, claimStatusText(claim.status));
  const line = h('p', { className: 'claim-line' },
    h('span', {}, '山脊领取号 '),
    h('code', {}, shortId(claim.id)),
    h('span', {}, ' · 领取人 '),
    h('b', {}, esc(claim.party)),
    h('span', {}, ` · ${timeLabel(claim.claimedAt)} `),
    badge,
  );

  const body = [line];
  if (claim.status === 'active') {
    body.push(h('p', { className: 'claim-note' }, '已领取第一项的山脊任务，但尚未发出图片请求。'));
    body.push(h('button', {
      className: 'btn-send',
      attrs: { type: 'button', 'data-action': 'send-ridge', 'data-claim': claim.id, 'data-testid': `send-ridge-${claim.id}` },
    }, '发送山脊图片请求'));
  } else if (claim.status === 'withdrawn') {
    body.push(h('p', { className: 'claim-note blocked-note', attrs: { role: 'alert' } }, `原领取已撤回${claim.withdrawReason ? `：${claim.withdrawReason}` : ''}。不能再发请求。`));
    body.push(h('button', {
      className: 'btn-blocked',
      attrs: { type: 'button', 'data-action': 'send-ridge', 'data-claim': claim.id, 'data-blocked': 'true', title: '原领取已撤回，发送会被拦截且不会产生图片请求', 'data-testid': `send-ridge-blocked-${claim.id}` },
    }, '发送山脊图片请求'));
    if (claim.blockedAttempts.length) {
      body.push(h('ul', { className: 'blocked-attempts' }, ...claim.blockedAttempts.map(attempt =>
        h('li', { dataset: { blockedAttempt: 'true' } }, `${timeLabel(attempt.at)} 拦截发送尝试（${attempt.party}）：${attempt.reason}`))));
    }
  } else if (claim.status === 'sent' || claim.status === 'fulfilled') {
    const transport = claim.transportId ? transportById(claim.transportId) : null;
    body.push(h('p', { className: 'claim-note' },
      claim.status === 'sent' ? '已实际发出山脊图片请求，等待响应。' : `山脊响应已作为真实传输返回：${transport?.path ?? ''}${transport?.bytes != null ? `，${transport.bytes} B` : ''}。`));
  }
  return h('div', {
    className: 'claim-record',
    dataset: { testid: 'claim-record', claimId: claim.id, claimStatus: claim.status },
  }, ...body);
}

function renderNorthTask(item) {
  const north = item.north;
  const transport = north.transportId ? transportById(north.transportId) : null;
  const state = north.state === 'none' ? 'pending' : north.state;
  const head = h('div', { className: 'segment-task-line' },
    h('strong', {}, '北坡详图'),
    transport
      ? h('span', {
          className: 'transport-ref',
          dataset: { testid: 'transport-ref', transportId: transport.id, transportKey: 'north', transportStatus: transport.status, northState: state },
        }, `传输 ${shortId(transport.id)} · ${transport.path} · 序号 ${transport.seq} · ${transport.status === 'loaded' ? `已返回${transport.bytes != null ? `（${transport.bytes} B）` : ''}` : transport.status === 'error' ? '请求失败' : '请求已发出，等待返回'}`)
      : h('span', { className: 'transport-ref transport-none', dataset: { northState: state } }, '尚未发起'),
  );

  const body = [head];
  if (north.role === 'participant') {
    body.push(h('p', { className: 'shared-note', dataset: { northWaiting: 'true' } }, `本项北坡已受理并等待同一张图（传输 ${shortId(north.transportId)}）；实际请求由 ${transport ? northRequesterLabel(transport) : '组内第一条'} 首发，本项不重复下载。`));
  }
  if (item.removed && north.role === 'requester') {
    body.push(h('p', { className: 'withdrawn-note' }, '本项已撤下：北坡请求由本项实际先发，该传输与响应保留为真实记录，可在回执与传输回查中核对。'));
  }
  if (north.state === 'ready' && !item.removed && item.status !== 'completed' && item.status !== 'handover-offered') {
    const targetSelect = h('select', {
      attrs: { 'data-handover-target': item.id, 'aria-label': `交接目标值班人（${item.label}）` },
      dataset: { handoverTarget: item.id, testid: `handover-target-${item.id}` },
    }, ...actorOptions(defaultHandoverTarget(item)));
    body.push(h('div', { className: 'north-actions' },
      h('button', {
        className: 'btn-primary',
        attrs: { type: 'button', 'data-action': 'receive-original', 'data-item': item.id, 'data-testid': `receive-original-${item.id}` },
      }, '从原领取接收'),
      h('span', { className: 'handover-row' }, h('label', {}, '或明确交给 '), targetSelect, h('button', {
        className: 'btn-handover',
        attrs: { type: 'button', 'data-action': 'offer-handover', 'data-item': item.id, 'data-testid': `offer-handover-${item.id}` },
      }, '交给接手值班人继续')),
    ));
  }
  if (item.status === 'handover-offered') {
    const handover = handoverById(north.handoverId);
    body.push(h('div', { className: 'handover-pending', dataset: { handoverStatus: 'offered' } },
      h('p', {}, `已明确交给值班人 ${handover?.toParty ?? ''} 继续，等待对方确认。`),
      h('button', {
        className: 'btn-primary',
        attrs: { type: 'button', 'data-action': 'confirm-handover', 'data-handover': handover?.id ?? '', 'data-testid': `confirm-handover-${item.id}` },
      }, `确认接收并完成（值班人 ${handover?.toParty ?? ''}）`),
    ));
  }
  if (item.status === 'completed') {
    const via = north.receivedVia === 'handover'
      ? `经明确交接，由值班人 ${north.confirmedBy} 确认完成`
      : `从原领取接收，值班人 ${north.confirmedBy} 确认`;
    body.push(h('p', { className: 'done-note', dataset: { completed: 'true' } }, `北坡交接已完成：${via}。`));
  }
  return h('div', { className: 'segment-task north-task', dataset: { segment: 'north', northState: state, testid: `north-task-${item.id}` } }, ...body);
}

function renderRidgeTask(item) {
  if (!item.needs.includes('ridge')) {
    return h('div', { className: 'segment-task ridge-task ridge-not-needed', dataset: { segment: 'ridge', ridgeState: 'not-needed' } },
      h('div', { className: 'segment-task-line' }, h('strong', {}, '山脊详图'), h('span', { className: 'transport-ref transport-none' }, '本条保存测量只含北坡，不需要山脊传输')));
  }
  const claim = item.ridge.claimId ? claimById(item.ridge.claimId) : session.claims.find(candidate => candidate.itemId === item.id && candidate.section === '山脊');
  const children = [h('div', { className: 'segment-task-line' }, h('strong', {}, '山脊详图'), h('span', { className: 'ridge-state-label', dataset: { ridgeState: item.ridge.state } }, claim ? claimStatusText(claim.status) : '未领取'))];
  if (claim) {
    children.push(renderClaim(item, claim));
  } else {
    children.push(h('button', {
      className: 'btn-claim',
      attrs: { type: 'button', 'data-action': 'claim-ridge', 'data-item': item.id, 'data-testid': `claim-ridge-${item.id}` },
    }, item.removed ? '登记山脊领取' : '领取山脊'));
    children.push(h('p', { className: 'claim-note muted' }, item.removed ? '该项已撤下，登记的领取将直接记为撤回。' : '由另一位值班人领取后再实际发出山脊图片请求。'));
  }
  return h('div', { className: 'segment-task ridge-task', dataset: { segment: 'ridge', ridgeState: item.ridge.state, testid: `ridge-task-${item.id}` } }, ...children);
}

function renderItemCard(item) {
  const source = item.sourceSnapshot;
  const head = h('header', { className: 'batch-item-head' },
    h('span', { className: 'item-seq' }, item.label),
    h('h4', {}, `${item.roundLabel} · 原测量 ${shortId(source.id)}`),
    h('span', { className: badgeClassForItem(item), dataset: { itemStatus: item.status }, text: itemStatusText(item) }),
  );

  const sourceLine = h('p', { className: 'item-source' },
    `保存时原测量：${source.viewport || '视口未记录'} · ${source.views.length} 次查看 · ${dateTimeLabel(source.createdAt)} · 原序列：`,
    h('span', { className: 'source-sequence' }, source.views.map(view => `${view.section}·${view.view}`).join(' → ') || '（无成功查看）'));

  const actions = [];
  if (!item.removed && item.status !== 'completed') {
    actions.push(h('button', {
      className: 'btn-remove',
      attrs: { type: 'button', 'data-action': 'remove-item', 'data-item': item.id, 'data-testid': `remove-item-${item.id}` },
    }, `撤掉${item.label}（从批量组撤下）`));
  }
  if (item.receiptId) {
    actions.push(h('button', {
      className: 'btn-link',
      attrs: { type: 'button', 'data-action': 'show-receipt', 'data-receipt': item.receiptId },
    }, '查看本项回执'));
  }

  return h('article', {
    className: `batch-item ${item.removed ? 'is-withdrawn' : ''} ${item.status === 'completed' ? 'is-completed' : ''}`,
    dataset: { testid: 'batch-item', itemId: item.id, itemSeq: String(item.seq), status: item.status, removed: item.removed ? 'true' : 'false' },
  }, head, sourceLine,
    h('div', { className: 'segment-tasks' }, renderNorthTask(item), renderRidgeTask(item)),
    h('div', { className: 'item-actions' }, ...actions),
  );
}

function renderLedger() {
  const rows = collectTransportRows({ session, observed, measurements: loadRecords() });
  const body = h('tbody', {}, ...rows.map(row => h('tr', { dataset: { testid: 'transport-row', section: row.section, source: row.source } },
    h('td', {}, row.sourceLabel),
    h('td', {}, row.section),
    h('td', { className: 'path-cell', title: row.path }, row.path),
    h('td', {}, row.status ?? '—'),
    h('td', {}, row.bytes != null ? `${row.bytes} B` : '—'),
    h('td', { className: 'requester-cell' }, row.requesterText ?? '—'),
  )));
  return h('section', { className: 'transport-ledger', 'aria-labelledby': 'ledger-title' },
    h('h4', { id: 'ledger-title' }, '实际传输回查（真实图片请求台账）'),
    h('p', { className: 'ledger-note' }, '汇总批量台账、本页 PerformanceObserver 实测与保存测量中 initiatorType=img 的图片资源；它们是本来发生的传输，可回查，但不能用来补完已撤项。'),
    rows.length
      ? h('table', { className: 'ledger-table' }, h('thead', {}, h('tr', {}, h('th', {}, '来源'), h('th', {}, '剖面'), h('th', {}, '图片路径'), h('th', {}, '状态'), h('th', {}, '实测字节'), h('th', {}, '首发 / 发起方'))), body)
      : h('p', { className: 'muted' }, '还没有图片传输。'),
  );
}

function renderEvents() {
  const events = [...(session?.events ?? [])].reverse();
  return h('section', { className: 'event-log-wrap' },
    h('h4', {}, '交接时间线'),
    h('ol', { className: 'event-log', dataset: { testid: 'event-log' } }, ...events.map(event =>
      h('li', { className: `event-item tone-${event.tone ?? 'info'}`, dataset: { eventId: event.id, tone: event.tone ?? 'info' } },
        h('time', {}, timeLabel(event.at)),
        h('span', {}, event.text)))));
}

function renderWorkspace() {
  const actorBar = h('div', { className: 'workspace-toolbar' },
    h('label', { className: 'actor-label' }, '当前值班人 ', renderActorSelect()),
    h('span', { className: 'session-code' }, `批次 ${shortId(session.id)} · 建立于 ${dateTimeLabel(session.createdAt)} · 状态：${session.status === 'finished' ? '已结束' : '执行中'}`),
    h('button', { className: 'btn-link', attrs: { type: 'button', 'data-action': 'new-batch', 'data-testid': 'new-batch' } }, '开始新的批量复跑'),
  );
  const summary = h('p', { className: 'batch-summary', dataset: { testid: 'batch-summary' } },
    `本组 ${session.items.length} 条；成功 ${session.items.filter(item => item.status === 'completed').length} 笔；已撤项 ${session.items.filter(item => item.removed).length} 笔。同一张北坡图在本批只允许一次实际下载。`);

  return h('div', { className: 'batch-workspace', dataset: { testid: 'batch-workspace', phase: session.status } },
    h('div', { className: 'batch-panel-head' }, h('h3', {}, '批量复跑执行台'), h('p', { className: 'batch-panel-sub' }, '按时间线操作：北坡共享传输、撤项、山脊领取拦截与交接确认均留痕。')),
    actorBar,
    summary,
    h('ol', { className: 'batch-items' }, ...session.items.map(renderItemCard)),
    renderLedger(),
    renderEvents(),
    h('p', { className: 'batch-live-status', attrs: { role: 'status', 'aria-live': 'polite' }, dataset: { lastStatus: lastStatus || '' } }, lastStatus),
  );
}

function renderPanel() {
  if (!panel) return;
  panel.replaceChildren(session ? renderWorkspace() : renderDraft());
}

/* -------------------------------- 回执渲染 ------------------------------- */

function renderReceipts() {
  if (!receiptsHost) return;
  const receipts = loadReceipts();
  if (!receipts.length) {
    receiptsHost.replaceChildren(h('p', { className: 'muted receipt-empty' }, '还没有批量复跑回执。在上方打开批量分配、勾选两条测量并执行后，每条复跑都会生成可独立确认的回执；回执保存在本机，刷新后仍可查看保存时的原测量。'));
    return;
  }
  const cards = [...receipts].reverse().map(renderReceiptCard);
  receiptsHost.replaceChildren(...cards);
}

function renderReceiptCard(receipt) {
  const source = receipt.sourceMeasurement ?? { views: [], resources: [], viewport: '', id: null, createdAt: null };
  const success = receipt.verdict === 'success';

  const sourceBlock = h('dl', { className: 'receipt-source' },
    h('dt', {}, '保存时的原测量'),
    h('dd', {}, `测量编号 ${shortId(source.id)}${source.previousId ? `；它本身是 ${shortId(source.previousId)} 的复跑` : '；原始记录'} · ${source.viewport || '视口未记录'} · 保存于 ${dateTimeLabel(source.createdAt)}`),
    h('dd', { className: 'source-sequence' }, `保存时查看序列：${(source.views ?? []).map(view => `${view.section}·${view.view}`).join(' → ') || '（无）'}`),
    h('dd', {}, `保存时采集资源 ${(source.resources ?? []).length} 个，其中图片传输 ${(source.resources ?? []).filter(r => r.kind === 'img' && /\.png$/i.test(String(r.path).split('?')[0])).length} 个`),
  );

  const northRows = [];
  if (receipt.north) {
    const north = receipt.north;
    northRows.push(h('div', { className: 'receipt-fact' }, h('span', { className: 'fact-label' }, '北坡传输：'), h('code', { dataset: { testid: 'receipt-north-transport' } }, `${north.code} / ${north.path}（请求序号 ${north.seq}，状态 ${north.status}${north.bytes != null ? `，${north.bytes} B` : ''}）`)));
    northRows.push(h('div', { className: 'receipt-fact requester-fact', dataset: { testid: 'receipt-north-requester' } },
      h('span', { className: 'fact-label' }, '实际发出请求的一方：'),
      h('b', {}, `${north.actualRequesterLabel} · ${north.actualRequesterParty}`),
      north.role === 'requester'
        ? h('span', { className: 'fact-tag' }, '（本回执对应项就是首发方）')
        : h('span', { className: 'fact-tag fact-tag-warn' }, `（真实北坡请求由被撤的${north.actualRequesterLabel}先发；本项为受理后共享等待，共用传输 ${north.code}）`),
    ));
    northRows.push(h('div', { className: 'receipt-fact' }, h('span', { className: 'fact-label' }, '本项接收方式：'),
      north.receivedVia === 'original-claim' ? h('span', {}, `从原领取接收 · 确认人 ${north.confirmedBy ?? '—'} · ${timeLabel(north.confirmedAt)}`)
        : north.receivedVia === 'handover' ? h('span', {}, `明确交接后继续 · 接手确认人 ${north.confirmedBy ?? '—'} · ${timeLabel(north.confirmedAt)}${receipt.handover ? `（移交人 ${receipt.handover.fromParty}）` : ''}`)
        : h('span', {}, '未接收（项已撤下，北坡传输仅作真实留痕）')));
  } else {
    northRows.push(h('p', { className: 'muted' }, '本回执没有北坡传输。'));
  }
  const northBlock = h('section', { className: 'receipt-block receipt-north', dataset: { testid: 'receipt-north-block' } }, h('h5', {}, '采用的北坡传输与实际请求方'), ...northRows);

  const ridgeBlockChildren = [h('h5', {}, '山脊领取与传输')];
  if (receipt.ridge) {
    const ridge = receipt.ridge;
    ridgeBlockChildren.push(h('div', { className: 'receipt-fact' }, h('span', { className: 'fact-label' }, '山脊领取：'), h('code', {}, ridge.code), h('span', {}, ` · ${ridge.party} 于 ${timeLabel(ridge.claimedAt)} 领取 · 状态：`), h('b', { dataset: { ridgeClaimStatus: ridge.status } }, claimStatusText(ridge.status))));
    if (ridge.status === 'withdrawn') {
      ridgeBlockChildren.push(h('p', { className: 'blocked-note' }, `原领取可查为撤回${ridge.withdrawnAt ? `（${timeLabel(ridge.withdrawnAt)}）` : ''}${ridge.withdrawReason ? `：${ridge.withdrawReason}` : ''}；未发出图片请求，发送动作已被拦截 ${ridge.blockedAttempts.length} 次。`));
      for (const attempt of ridge.blockedAttempts) {
        ridgeBlockChildren.push(h('p', { className: 'blocked-attempt-line' }, `· ${timeLabel(attempt.at)}：${attempt.reason}`));
      }
    }
    if (ridge.transport) {
      ridgeBlockChildren.push(h('div', { className: 'receipt-fact' }, h('span', { className: 'fact-label' }, '山脊传输：'), h('code', {}, `${ridge.transport.code} / ${ridge.transport.path}（${ridge.transport.status}${ridge.transport.bytes != null ? `，${ridge.transport.bytes} B` : ''}，发起方 ${ridge.transport.requestedByParty}）`)));
    } else if (ridge.status === 'withdrawn' || ridge.status === 'active') {
      ridgeBlockChildren.push(h('p', { className: 'muted' }, '该领取只领未发，没有山脊图片传输。'));
    }
  } else {
    ridgeBlockChildren.push(h('p', { className: 'muted' }, '本条复跑不含山脊任务。'));
  }
  // 其他真实山脊传输的回查：不能用于完成已撤项
  const ridgeLookups = collectTransportRows({ session: { transports: [] }, observed, measurements: loadRecords() })
    .filter(row => row.section === '山脊' && row.source !== 'batch');
  if (!success) {
    ridgeBlockChildren.push(h('div', { className: 'lookup-note', dataset: { testid: 'ridge-lookup-note' } },
      h('p', {}, '传输回查规则：其他测量（如保存时的原记录）若已实际请求山脊并收到响应，只能作为“本来发生的传输”回查；不能据此完成本已撤项。'),
      ...ridgeLookups.slice(0, 4).map(row => h('p', { className: 'lookup-row' }, `· [${row.sourceLabel}] ${row.path}${row.bytes != null ? `，${row.bytes} B` : ''} —— 可回查，不可顶替本项完成。`))));
  }
  const ridgeBlock = h('section', { className: 'receipt-block receipt-ridge', dataset: { testid: 'receipt-ridge-block' } }, ...ridgeBlockChildren);

  const timeline = h('details', { className: 'receipt-details' },
    h('summary', {}, `交接时间线（${receipt.timeline?.length ?? 0} 条，点击展开）`),
    h('ol', { className: 'event-log receipt-timeline' }, ...(receipt.timeline ?? []).map(event =>
      h('li', { className: `event-item tone-${event.tone ?? 'info'}` }, h('time', {}, timeLabel(event.at)), h('span', {}, event.text)))));

  const download = h('button', {
    className: 'btn-link',
    attrs: { type: 'button', 'data-action': 'download-receipt', 'data-receipt': receipt.id, 'data-testid': `download-receipt-${receipt.id}` },
  }, '下载回执 JSON');

  const verdictBadge = h('span', {
    className: `receipt-verdict badge ${success ? 'badge-success' : 'badge-withdrawn'}`,
    dataset: { testid: 'receipt-verdict', verdict: receipt.verdict },
  }, success ? '成功 · 可独立确认' : '已撤项 · 回执留存');

  return h('article', {
    className: `receipt-card ${success ? 'receipt-success' : 'receipt-withdrawn'}`,
    dataset: { testid: 'receipt-card', receiptId: receipt.id, verdict: receipt.verdict, itemSeq: String(receipt.itemSeq) },
  },
    h('header', { className: 'receipt-head' }, h('div', {}, h('h4', {}, receipt.title), h('p', { className: 'receipt-code' }, `回执编号 ${receipt.code} · 签发 ${dateTimeLabel(receipt.createdAt)}`)), verdictBadge),
    sourceBlock,
    northBlock,
    ridgeBlock,
    timeline,
    h('footer', { className: 'receipt-actions' }, download),
  );
}

function downloadReceipt(receiptId) {
  const receipt = loadReceipts().find(item => item.id === receiptId);
  if (!receipt) return;
  const blob = new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `batch-rerun-receipt-${receipt.code}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* -------------------------------- 事件绑定 ------------------------------- */

function handlePanelClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button || !panel.contains(button)) return;
  const action = button.dataset.action;
  if (action === 'start-batch') startBatch();
  else if (action === 'remove-item') removeItem(button.dataset.item);
  else if (action === 'claim-ridge') claimRidge(button.dataset.item);
  else if (action === 'send-ridge') void sendRidge(button.dataset.claim);
  else if (action === 'receive-original') receiveOriginal(button.dataset.item);
  else if (action === 'offer-handover') offerHandover(button.dataset.item);
  else if (action === 'confirm-handover') confirmHandover(button.dataset.handover);
  else if (action === 'new-batch') newBatch();
  else if (action === 'show-receipt') {
    const card = receiptsHost.querySelector(`[data-receipt-id="${CSS.escape(button.dataset.receipt)}"]`);
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (action === 'download-receipt') downloadReceipt(button.dataset.receipt);
}

function handlePanelChange(event) {
  const target = event.target;
  if (target.matches('[data-actor-select]')) {
    setActor(target.value);
    return;
  }
  if (target.matches('[data-pick-all]')) {
    const checked = target.checked;
    panel.querySelectorAll('input[data-pick]').forEach(input => { input.checked = checked; });
    return;
  }
  if (target.matches('input[data-pick]')) {
    const all = panel.querySelector('input[data-pick-all]');
    const picks = [...panel.querySelectorAll('input[data-pick]')];
    if (all) all.checked = picks.every(input => input.checked);
  }
}

export function mountBatchWorkbench() {
  if (!panel || !receiptsHost || !entryButton) return;
  entryButton.addEventListener('click', () => {
    if (panel.hidden) openAssignment();
    else closePanel();
  });
  panel.addEventListener('click', handlePanelClick);
  panel.addEventListener('change', handlePanelChange);

  startImageObserver(rows => {
    addObservedTransports(rows);
    observed = loadObservedTransports();
    if (!panel.hidden && session) renderPanel();
    renderReceipts();
  });

  window.addEventListener('desk-measurements-changed', () => {
    if (panel.hidden) return;
    if (!session) renderPanel();
  });

  renderReceipts();
  if (session) renderPanel();

  // 供自动化复核 / 值班脚本直接查询与驱动（与界面动作等价，同样走真实传输与落盘）。
  window.deskBatch = {
    version: 1,
    open: openAssignment,
    close: closePanel,
    getState: () => JSON.parse(JSON.stringify(session)),
    getReceipts: () => loadReceipts(),
    listMeasurements: () => loadRecords(),
    start: ids => startBatch(ids),
    setActor,
    removeItem,
    claimRidge,
    sendRidge: claimId => sendRidge(claimId),
    receiveOriginal,
    offerHandover,
    confirmHandover,
    transportRows: () => collectTransportRows({ session, observed: loadObservedTransports(), measurements: loadRecords() }),
  };
}
