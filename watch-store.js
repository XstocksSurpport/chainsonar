const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const { dataFile } = require("./storage-path");
const jsonStore = require("./json-blob-store");

const WATCH_FILE = dataFile("watch-store.json");
const WATCH_KEY = "watch-store.json";

function defaultUserConfig() {
  return {
    selections: [],
    upcomingSubscriptions: [],
    watchUpcomingMainnets: false,
    push: {
      telegram: { token: "", chatId: "" },
      wechat: { webhook: "" }
    },
    pro: {
      tokens: [],
      wallets: []
    },
    pushState: {
      sent: {},
      proSnapshots: {}
    },
    updatedAt: null
  };
}

function normalizeUserConfig(raw = {}) {
  const base = defaultUserConfig();
  return {
    selections: Array.isArray(raw.selections) ? raw.selections : base.selections,
    upcomingSubscriptions: Array.isArray(raw.upcomingSubscriptions)
      ? raw.upcomingSubscriptions
      : base.upcomingSubscriptions,
    watchUpcomingMainnets: Boolean(raw.watchUpcomingMainnets),
    push: {
      telegram: {
        token: String(raw.push?.telegram?.token || "").trim(),
        chatId: String(raw.push?.telegram?.chatId || "").trim()
      },
      wechat: {
        webhook: String(raw.push?.wechat?.webhook || "").trim()
      }
    },
    pro: {
      tokens: Array.isArray(raw.pro?.tokens) ? raw.pro.tokens : [],
      wallets: Array.isArray(raw.pro?.wallets) ? raw.pro.wallets : []
    },
    pushState: {
      sent: raw.pushState?.sent && typeof raw.pushState.sent === "object" ? raw.pushState.sent : {},
      proSnapshots:
        raw.pushState?.proSnapshots && typeof raw.pushState.proSnapshots === "object"
          ? raw.pushState.proSnapshots
          : {}
    },
    updatedAt: raw.updatedAt || null
  };
}

async function readStore() {
  const json = await jsonStore.readJson(WATCH_KEY, { users: {} });
  return json && typeof json === "object" ? json : { users: {} };
}

async function writeStore(store) {
  await jsonStore.writeJson(WATCH_KEY, store);
  try {
    await fsp.writeFile(WATCH_FILE, JSON.stringify(store, null, 2), "utf8");
  } catch {
    // local mirror optional
  }
}

async function linkWatchConfig(fromKey, toKey) {
  if (!fromKey || !toKey || fromKey === toKey) return toKey;
  const store = await readStore();
  const from = store.users?.[fromKey];
  if (!from) return toKey;
  const to = normalizeUserConfig(store.users?.[toKey]);
  const source = normalizeUserConfig(from);
  const merged = normalizeUserConfig({
    selections: to.selections.length ? to.selections : source.selections,
    upcomingSubscriptions: to.upcomingSubscriptions.length
      ? to.upcomingSubscriptions
      : source.upcomingSubscriptions,
    watchUpcomingMainnets: to.watchUpcomingMainnets || source.watchUpcomingMainnets,
    push: {
      telegram: {
        token: to.push.telegram.token || source.push.telegram.token,
        chatId: to.push.telegram.chatId || source.push.telegram.chatId
      },
      wechat: {
        webhook: to.push.wechat.webhook || source.push.wechat.webhook
      }
    },
    pro: {
      tokens: to.pro.tokens.length ? to.pro.tokens : source.pro.tokens,
      wallets: to.pro.wallets.length ? to.pro.wallets : source.pro.wallets
    },
    pushState: {
      sent: { ...source.pushState.sent, ...to.pushState.sent },
      proSnapshots: { ...source.pushState.proSnapshots, ...to.pushState.proSnapshots }
    },
    updatedAt: new Date().toISOString()
  });
  store.users[toKey] = merged;
  delete store.users[fromKey];
  await writeStore(store);
  return toKey;
}

async function getWatchConfig(userId) {
  if (!userId) return defaultUserConfig();
  const store = await readStore();
  return normalizeUserConfig(store.users?.[userId]);
}

async function saveWatchConfig(userId, patch = {}) {
  if (!userId) throw new Error("缺少用户 ID");
  const store = await readStore();
  const existing = normalizeUserConfig(store.users?.[userId]);
  const next = normalizeUserConfig({
    ...existing,
    ...patch,
    push: { ...existing.push, ...(patch.push || {}) },
    pro: { ...existing.pro, ...(patch.pro || {}) },
    pushState: patch.pushState ? { ...existing.pushState, ...patch.pushState } : existing.pushState,
    updatedAt: new Date().toISOString()
  });
  store.users = store.users || {};
  store.users[userId] = next;
  await writeStore(store);
  return next;
}

async function mergeWatchConfig(userId, patch = {}) {
  const existing = await getWatchConfig(userId);
  return saveWatchConfig(userId, {
    selections: patch.selections ?? existing.selections,
    upcomingSubscriptions: patch.upcomingSubscriptions ?? existing.upcomingSubscriptions,
    watchUpcomingMainnets: patch.watchUpcomingMainnets ?? existing.watchUpcomingMainnets,
    push: patch.push ?? existing.push,
    pro: patch.pro ?? existing.pro
  });
}

async function listUserIds() {
  const store = await readStore();
  return Object.keys(store.users || {});
}

async function updatePushState(userId, { sent = {}, proSnapshots = {} } = {}) {
  if (!userId) return;
  const store = await readStore();
  const existing = normalizeUserConfig(store.users?.[userId]);
  if (!store.users?.[userId]) return;
  existing.pushState.sent = { ...existing.pushState.sent, ...sent };
  existing.pushState.proSnapshots = { ...existing.pushState.proSnapshots, ...proSnapshots };
  existing.updatedAt = new Date().toISOString();
  store.users[userId] = existing;
  await writeStore(store);
}

function newProId() {
  return crypto.randomBytes(8).toString("hex");
}

function clientSafeConfig(config) {
  const normalized = normalizeUserConfig(config);
  return {
    selections: normalized.selections,
    upcomingSubscriptions: normalized.upcomingSubscriptions,
    watchUpcomingMainnets: normalized.watchUpcomingMainnets,
    push: normalized.push,
    pro: normalized.pro,
    updatedAt: normalized.updatedAt
  };
}

module.exports = {
  WATCH_FILE,
  defaultUserConfig,
  normalizeUserConfig,
  getWatchConfig,
  saveWatchConfig,
  mergeWatchConfig,
  linkWatchConfig,
  listUserIds,
  updatePushState,
  newProId,
  clientSafeConfig
};
