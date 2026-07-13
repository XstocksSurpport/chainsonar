const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

const { dataFile } = require("./storage-path");
const { TREASURY_EVM, paymentCatalog } = require("./payment-config");
const jsonStore = require("./json-blob-store");

const MEMBERSHIP_FILE = dataFile("membership-store.json");
const MEMBERSHIP_KEY = "membership-store.json";

const PLANS = {
  monthly: { id: "monthly", label: "月卡", priceUsd: 6.66, tier: "member", days: 30 },
  quarterly: { id: "quarterly", label: "季度卡", priceUsd: 16.66, tier: "member", days: 90 },
  annual: { id: "annual", label: "年卡", priceUsd: 66.66, tier: "member", days: 365 }
};

const TIER_LIMITS = {
  free: 0,
  member: 5,
  pro: 999
};

const MEMBER_BENEFITS = [
  "自选公链监控",
  "待上线主网订阅",
  "公链异动推送",
  "冷门 meme 推送",
  "Telegram / 微信机器人推送（含监控摘要）"
];

const PRO_BENEFITS = [
  "任意公链代币监控（价格 / 成交额 / 持币地址）",
  "任意公链钱包地址监控（买卖 / 转移）",
  "冷门公链突发事件高强度提醒服务",
  "24 小时客服服务",
  "公链业务定制"
];

const PRO_CONTACT = {
  label: "Telegram 客服",
  url: "https://t.me/gghjhjk3t"
};

function normalizeTier(tier) {
  if (tier === "pro") return "pro";
  if (tier === "member_max" || tier === "max" || tier === "member" || tier === "vip") return "member";
  return "free";
}

function tierLimit(tier) {
  return TIER_LIMITS[normalizeTier(tier)] ?? 0;
}

async function readStore() {
  const json = await jsonStore.readJson(MEMBERSHIP_KEY, { users: {} });
  return json && typeof json === "object" ? json : { users: {} };
}

async function writeStore(store) {
  await jsonStore.writeJson(MEMBERSHIP_KEY, store);
  try {
    await fsp.writeFile(MEMBERSHIP_FILE, JSON.stringify(store, null, 2), "utf8");
  } catch {
    // local mirror optional
  }
}

function normalizeWallet(address) {
  if (!address) return null;
  const trimmed = String(address).trim().toLowerCase();
  return /^0x[a-f0-9]{40}$/.test(trimmed) ? trimmed : null;
}

function walletUserKey(wallet) {
  return `wallet:${wallet}`;
}

const PERMANENT_EXPIRES_AT = "2099-12-31T23:59:59.999Z";

function findMembershipRecord(store, userId, walletAddress = null) {
  if (userId && store.users?.[userId]) return store.users[userId];
  const wallet = normalizeWallet(walletAddress);
  if (wallet && store.users?.[walletUserKey(wallet)]) return store.users[walletUserKey(wallet)];
  if (wallet) {
    for (const record of Object.values(store.users || {})) {
      if (normalizeWallet(record?.walletAddress) === wallet) return record;
    }
  }
  return null;
}

function activeMembership(record) {
  if (!record?.expiresAt) return null;
  const expiresAt = new Date(record.expiresAt).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  return {
    plan: record.plan,
    tier: normalizeTier(record.tier),
    expiresAt: record.expiresAt,
    txHash: record.txHash || null,
    network: record.network || null,
    stablecoin: record.stablecoin || null
  };
}

async function getMembershipForUser(userId, walletAddress = null) {
  if (!userId && !walletAddress) {
    return { tier: "free", limit: 0, active: false, plan: null, expiresAt: null };
  }
  const store = await readStore();
  const record = findMembershipRecord(store, userId, walletAddress);
  const active = activeMembership(record);
  if (!active) {
    return { tier: "free", limit: 0, active: false, plan: null, expiresAt: null };
  }
  return {
    tier: active.tier,
    limit: tierLimit(active.tier),
    active: true,
    plan: active.plan,
    expiresAt: active.expiresAt,
    permanent: Boolean(record?.permanent),
    txHash: active.txHash,
    network: active.network,
    stablecoin: active.stablecoin || null
  };
}

function findWalletMembershipKey(store, wallet) {
  if (!wallet) return null;
  const walletKey = walletUserKey(wallet);
  if (store.users?.[walletKey] && activeMembership(store.users[walletKey])) return walletKey;
  for (const [key, record] of Object.entries(store.users || {})) {
    if (normalizeWallet(record?.walletAddress) === wallet && activeMembership(record)) return key;
  }
  return null;
}

async function ensureUserLinked({ userId, walletAddress = null }) {
  const wallet = normalizeWallet(walletAddress);
  if (!userId) {
    const walletKey = findWalletMembershipKey(await readStore(), wallet);
    return { userId: walletKey || null, walletAddress: wallet, linked: false };
  }
  const store = await readStore();
  if (activeMembership(store.users?.[userId])) {
    return { userId, walletAddress: wallet, linked: false };
  }
  const walletKey = findWalletMembershipKey(store, wallet);
  if (!walletKey) {
    return { userId, walletAddress: wallet, linked: false };
  }
  const walletRecord = store.users[walletKey];
  store.users[userId] = {
    ...walletRecord,
    walletAddress: wallet || walletRecord.walletAddress || null,
    linkedFrom: walletKey,
    linkedAt: new Date().toISOString()
  };
  if (walletKey !== userId) delete store.users[walletKey];
  await writeStore(store);
  return { userId, walletAddress: wallet, linked: true, fromKey: walletKey };
}

async function activatePermanentMembership({ userId, walletAddress, tier = "member", note = null }) {
  const wallet = normalizeWallet(walletAddress);
  if (!userId && !wallet) throw new Error("缺少用户 ID 或钱包地址");
  const store = await readStore();
  const key = userId || walletUserKey(wallet);
  store.users = store.users || {};
  store.users[key] = {
    plan: "permanent",
    tier: normalizeTier(tier),
    priceUsd: null,
    expiresAt: PERMANENT_EXPIRES_AT,
    permanent: true,
    activatedAt: new Date().toISOString(),
    txHash: null,
    network: null,
    stablecoin: null,
    walletAddress: wallet,
    note: note || "永久会员 · 手动开通"
  };
  await writeStore(store);
  return getMembershipForUser(userId, wallet);
}

async function activateProMembership({ userId, days = 365, note = null }) {
  if (!userId) throw new Error("缺少用户 ID");
  const store = await readStore();
  const now = Date.now();
  const existing = store.users?.[userId];
  const base =
    existing?.expiresAt && new Date(existing.expiresAt).getTime() > now
      ? new Date(existing.expiresAt).getTime()
      : now;
  const expiresAt = new Date(base + days * 24 * 60 * 60_000).toISOString();
  store.users = store.users || {};
  store.users[userId] = {
    plan: "pro",
    tier: "pro",
    priceUsd: null,
    expiresAt,
    activatedAt: new Date().toISOString(),
    txHash: null,
    network: null,
    walletAddress: null,
    note: note || "Pro · 客服手动开通"
  };
  await writeStore(store);
  return getMembershipForUser(userId);
}

async function activateMembership({ userId, planId, txHash, network, walletAddress, stablecoin = null }) {
  const plan = PLANS[planId];
  if (!plan) throw new Error("无效套餐");
  if (!userId) throw new Error("缺少用户 ID");
  const store = await readStore();
  const existing = store.users?.[userId];
  const now = Date.now();
  const base = existing?.expiresAt && new Date(existing.expiresAt).getTime() > now ? new Date(existing.expiresAt).getTime() : now;
  const expiresAt = new Date(base + plan.days * 24 * 60 * 60_000).toISOString();
  store.users = store.users || {};
  store.users[userId] = {
    plan: plan.id,
    tier: plan.tier,
    priceUsd: plan.priceUsd,
    expiresAt,
    activatedAt: new Date().toISOString(),
    txHash: txHash || null,
    network: network || null,
    stablecoin: stablecoin || null,
    walletAddress: walletAddress || null
  };
  await writeStore(store);
  return getMembershipForUser(userId);
}

function membershipCatalog() {
  return {
    treasuryEvm: TREASURY_EVM,
    plans: Object.values(PLANS),
    tiers: TIER_LIMITS,
    benefits: MEMBER_BENEFITS,
    payment: paymentCatalog(),
    pro: {
      tier: "pro",
      label: "Pro 会员",
      benefits: PRO_BENEFITS,
      contact: PRO_CONTACT,
      note: "代币 / 钱包级监控与企业定制需联系客服单独开通，不含在标准会员套餐内。"
    },
    freePolicy: "普通用户无监控与推送权限，开通会员后解锁全部监控能力。"
  };
}

module.exports = {
  PLANS,
  TIER_LIMITS,
  MEMBER_BENEFITS,
  PRO_BENEFITS,
  PRO_CONTACT,
  TREASURY_EVM,
  normalizeTier,
  tierLimit,
  getMembershipForUser,
  ensureUserLinked,
  normalizeWallet,
  walletUserKey,
  activateMembership,
  activatePermanentMembership,
  activateProMembership,
  membershipCatalog
};
