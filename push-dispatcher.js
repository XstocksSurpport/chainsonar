const watchStore = require("./watch-store");
const membership = require("./membership");
const proWatch = require("./pro-watch");

const PUSH_DEDUPE_MS = Number(process.env.PUSH_DEDUPE_MS || 30 * 60_000);
const MAX_ITEMS_PER_CYCLE = 12;

function pushItemKey(item) {
  const parts = [item.kind || "alert", item.title || "", item.detail || "", item.chain || item.chainName || ""];
  return parts.join("|").slice(0, 240);
}

function buildMemePushFeed(items = []) {
  return (items || []).slice(0, 10).map(item => {
    const pct = Number(item.priceChange24h);
    const pctText = Number.isFinite(pct) ? `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%` : "—";
    return {
      kind: "meme",
      title: `${item.chainName || item.chain} · ${item.tokenSymbol || "meme"}`,
      detail: `24h ${pctText} · 市值 ${formatUsdShort(item.marketCapUsd)} · 成交 ${formatUsdShort(item.volume24h)}`,
      sourceUrl: item.sourceUrl || null,
      chain: item.chainName || item.chain,
      chainName: item.chainName || item.chain,
      at: new Date().toISOString()
    };
  });
}

function formatUsdShort(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

function filterFreshPushItems(items, sentState = {}) {
  const now = Date.now();
  const fresh = [];
  const markSent = {};
  for (const item of items || []) {
    const key = pushItemKey(item);
    const last = sentState[key] ? new Date(sentState[key]).getTime() : 0;
    if (last && now - last < PUSH_DEDUPE_MS) continue;
    fresh.push(item);
    markSent[key] = new Date().toISOString();
    if (fresh.length >= MAX_ITEMS_PER_CYCLE) break;
  }
  return { fresh, markSent };
}

function formatPushBlock(items) {
  const lines = ["【ChainSonar 链声纳 · 监控推送】", ""];
  for (const item of items) {
    lines.push(`▸ ${item.title}`);
    if (item.detail) lines.push(`  ${item.detail}`);
    if (item.sourceUrl) lines.push(`  ${item.sourceUrl}`);
    lines.push("");
  }
  lines.push(`时间 ${new Date().toLocaleString("zh-CN", { hour12: false })}`);
  return lines.join("\n").trim();
}

async function sendTelegram({ token, chatId }, text) {
  if (!token || !chatId || !text) return { ok: false, error: "missing config" };
  const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
  const body = JSON.stringify({
    chat_id: chatId,
    text: text.slice(0, 4000),
    disable_web_page_preview: true
  });
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.ok === false) {
    return { ok: false, error: json.description || `HTTP ${response.status}` };
  }
  return { ok: true };
}

async function sendWeChat({ webhook }, text) {
  if (!webhook || !text) return { ok: false, error: "missing webhook" };
  const body = JSON.stringify({
    msgtype: "text",
    text: { content: text.slice(0, 1800) }
  });
  const response = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || (json.errcode != null && json.errcode !== 0)) {
    return { ok: false, error: json.errmsg || `HTTP ${response.status}` };
  }
  return { ok: true };
}

async function collectUserPushFeed(userId, config, deps = {}) {
  const { walletAddress = null } = deps;
  let member = await membership.getMembershipForUser(userId, walletAddress);
  if (!member.active && String(userId).startsWith("wallet:")) {
    member = await membership.getMembershipForUser(null, userId.slice(7));
  }
  if (!member.active) return [];

  const {
    buildChainWatchResponse = null,
    anomalyPushFeed = [],
    memeItems = [],
    scanPro = true
  } = deps;

  const feeds = [];

  if (buildChainWatchResponse) {
    const board = await buildChainWatchResponse({
      userId,
      walletAddress,
      tier: member.tier,
      selections: config.selections || [],
      push: config.push || {},
      upcomingSubscriptions: config.upcomingSubscriptions || [],
      watchUpcomingMainnets: Boolean(config.watchUpcomingMainnets)
    });
    feeds.push(...(board.pushFeed || []));
  }

  feeds.push(...(anomalyPushFeed || []));
  feeds.push(...buildMemePushFeed(memeItems));

  if (scanPro && member.tier === "pro") {
    const proResult = await proWatch.scanProWatches(config.pro || {}, config.pushState?.proSnapshots || {});
    feeds.push(...proResult.pushItems);
    if (Object.keys(proResult.proSnapshots || {}).length) {
      await watchStore.updatePushState(userId, { proSnapshots: proResult.proSnapshots });
    }
  }

  return dedupePushItems(feeds);
}

function dedupePushItems(items = []) {
  const seen = new Set();
  const unique = [];
  for (const item of items || []) {
    const key = pushItemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

async function dispatchUserPush(userId, config, deps = {}) {
  const { force = false, walletAddress = null } = deps;
  const tg = config.push?.telegram || {};
  const wx = config.push?.wechat || {};
  const hasTg = Boolean(tg.token && tg.chatId);
  const hasWx = Boolean(wx.webhook);
  if (!hasTg && !hasWx) return { userId, skipped: true, reason: "no channels" };

  let member = await membership.getMembershipForUser(userId, walletAddress);
  if (!member.active && String(userId).startsWith("wallet:")) {
    member = await membership.getMembershipForUser(null, userId.slice(7));
  }
  if (!member.active) return { userId, skipped: true, reason: "not member" };

  const allItems = await collectUserPushFeed(userId, config, deps);
  let items = [];
  let markSent = {};
  if (force) {
    items = (allItems || []).slice(0, MAX_ITEMS_PER_CYCLE);
    markSent = Object.fromEntries(items.map(item => [pushItemKey(item), new Date().toISOString()]));
  } else {
    const filtered = filterFreshPushItems(allItems, config.pushState?.sent || {});
    items = filtered.fresh;
    markSent = filtered.markSent;
  }
  if (!items.length) {
    return { userId, skipped: true, reason: "no fresh items", count: 0, total: allItems.length };
  }

  const text = formatPushBlock(items);
  const results = { userId, count: items.length, total: allItems.length, telegram: null, wechat: null };

  if (hasTg) results.telegram = await sendTelegram(tg, text);
  if (hasWx) results.wechat = await sendWeChat(wx, text);

  const sentOk = (hasTg && results.telegram?.ok) || (hasWx && results.wechat?.ok);
  if (!sentOk) {
    return {
      userId,
      skipped: true,
      reason: "send_failed",
      count: items.length,
      telegram: results.telegram,
      wechat: results.wechat,
      error:
        results.telegram?.error ||
        results.wechat?.error ||
        "推送发送失败，请检查 Bot Token / Chat ID / Webhook"
    };
  }

  await watchStore.updatePushState(userId, { sent: markSent });
  return results;
}

async function runPushCycle(deps = {}) {
  const userIds = await watchStore.listUserIds();
  const summary = { scanned: userIds.length, dispatched: 0, errors: 0, details: [] };

  for (const userId of userIds) {
    try {
      const config = await watchStore.getWatchConfig(userId);
      const hasChannel = Boolean(
        (config.push?.telegram?.token && config.push?.telegram?.chatId) || config.push?.wechat?.webhook
      );
      if (!hasChannel) continue;
      const result = await dispatchUserPush(userId, config, deps);
      if (!result.skipped) summary.dispatched += 1;
      summary.details.push(result);
    } catch (error) {
      summary.errors += 1;
      summary.details.push({ userId, error: error.message });
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  return summary;
}

module.exports = {
  PUSH_DEDUPE_MS,
  pushItemKey,
  buildMemePushFeed,
  filterFreshPushItems,
  formatPushBlock,
  sendTelegram,
  sendWeChat,
  dedupePushItems,
  collectUserPushFeed,
  dispatchUserPush,
  runPushCycle
};
