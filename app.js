let dashboardData = null;
let running = true;
let currentView = "radar";
let poolFilter = "all";
let chainWatchData = null;
let memeMonitorData = null;
let pendingContractCopy = null;
const LIGHT_REFRESH_MS = 60_000;
const HEAVY_REFRESH_MS = 10 * 60_000;
const YIELDS_REFRESH_MS = 15 * 60_000;
const SOURCE_PENDING_TEXT = "数据源未返回";

const WATCH_STORAGE_KEY = "chainhunter-watch-v1";

function loadChainWatchConfig() {
  try {
    const raw = localStorage.getItem(WATCH_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        selections: parsed.selections || [],
        upcomingSubscriptions: parsed.upcomingSubscriptions || [],
        watchUpcomingMainnets: Boolean(parsed.watchUpcomingMainnets),
        push: parsed.push || { telegram: {}, wechat: {} },
        pro: parsed.pro || { tokens: [], wallets: [] }
      };
    }
  } catch {
    // ignore corrupt storage
  }
  return {
    selections: [],
    upcomingSubscriptions: [],
    watchUpcomingMainnets: false,
    push: { telegram: {}, wechat: {} },
    pro: { tokens: [], wallets: [] }
  };
}

let chainWatchConfig = loadChainWatchConfig();

function isMemberUser() {
  return Boolean(authState()?.isMember?.());
}

function isProUser() {
  return Boolean(isMemberUser() && authState()?.memberTier?.() === "pro");
}

function upcomingRowKey(item) {
  if (item?.key) return item.key;
  if (item?.chainId != null) return `id:${item.chainId}`;
  return `name:${String(item?.name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")}`;
}

function isUpcomingSubscribed(item) {
  const key = upcomingRowKey(item);
  return (chainWatchConfig.upcomingSubscriptions || []).some(row => row.key === key);
}

function requireMemberAction(onAllowed) {
  if (!isWatchLoggedIn()) {
    authState()?.showLoginModal?.();
    return;
  }
  if (!isMemberUser()) {
    window.dispatchEvent(new CustomEvent("chain-show-membership"));
    return;
  }
  onAllowed();
}

function toggleUpcomingSubscription(item) {
  requireMemberAction(() => {
    const key = upcomingRowKey(item);
    const list = chainWatchConfig.upcomingSubscriptions || [];
    const exists = list.some(row => row.key === key);
    chainWatchConfig.upcomingSubscriptions = exists
      ? list.filter(row => row.key !== key)
      : [
          ...list,
          {
            key,
            chainId: item.chainId ?? null,
            name: item.name,
            subscribedAt: new Date().toISOString()
          }
        ];
    saveChainWatchConfig();
    if (dashboardData?.upcomingMainnets) {
      renderUpcomingMainnets(dashboardData.upcomingMainnets, dashboardData.panels || {});
    }
    if (isWatchLoggedIn()) loadChainWatch();
  });
}

function formatUpcomingDateLabel(item) {
  if (!item?.launchDate) return "日期待定";
  if (item.daysUntilLaunch === 0) return `今天 · ${item.launchDate}`;
  if (item.daysUntilLaunch != null) {
    const suffix = item.expectedLaunchLabel ? ` · ${item.expectedLaunchLabel}` : "";
    return `${item.launchDate} · ${item.daysUntilLaunch} 天后${suffix}`;
  }
  return item.launchDate;
}

function syncUpcomingWatchControls() {
  const toggle = document.querySelector("#watch-upcoming-all");
  const hint = document.querySelector("#watch-upcoming-member-hint");
  const member = isMemberUser();
  if (toggle) {
    toggle.checked = Boolean(chainWatchConfig.watchUpcomingMainnets);
    toggle.disabled = !member;
  }
  if (hint) {
    hint.textContent = member ? "会员已解锁 · 可监控全部或单链订阅" : "普通用户无权限 · 开通会员后可订阅";
  }
}

function saveChainWatchConfig() {
  localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(chainWatchConfig));
  persistWatchConfigToServer().catch(() => {});
}

async function persistWatchConfigToServer() {
  const identity = authRequestIdentity();
  if (!identity.userId && !identity.walletAddress) return;
  await fetch("/api/watch-config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...identity,
      selections: chainWatchConfig.selections || [],
      upcomingSubscriptions: chainWatchConfig.upcomingSubscriptions || [],
      watchUpcomingMainnets: Boolean(chainWatchConfig.watchUpcomingMainnets),
      push: chainWatchConfig.push || {},
      pro: chainWatchConfig.pro || { tokens: [], wallets: [] }
    })
  });
}

async function syncWatchConfigFromServer() {
  const identity = authRequestIdentity();
  if (!identity.userId && !identity.walletAddress) return;
  try {
    const params = new URLSearchParams();
    if (identity.userId) params.set("userId", identity.userId);
    if (identity.walletAddress) params.set("walletAddress", identity.walletAddress);
    const response = await fetch(`/api/watch-config?${params}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) return;
    chainWatchConfig = {
      selections: data.selections || [],
      upcomingSubscriptions: data.upcomingSubscriptions || [],
      watchUpcomingMainnets: Boolean(data.watchUpcomingMainnets),
      push: data.push || { telegram: {}, wechat: {} },
      pro: data.pro || { tokens: [], wallets: [] }
    };
    localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(chainWatchConfig));
    syncPushChannelUi();
    renderWatchSelectedChips();
    renderProWatchLists();
    syncProWatchPanel();
  } catch {
    // keep local fallback
  }
}

async function proWatchAction(payload) {
  const identity = authRequestIdentity();
  if (!identity.userId && !identity.walletAddress) {
    authState()?.showLoginModal?.();
    return null;
  }
  if (!isProUser()) {
    window.dispatchEvent(new CustomEvent("chain-show-membership"));
    return null;
  }
  const response = await fetch("/api/pro-watch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...identity, ...payload })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  chainWatchConfig.pro = data.pro || { tokens: [], wallets: [] };
  saveChainWatchConfig();
  renderProWatchLists();
  loadChainWatch();
  return data;
}

function syncProWatchPanel() {
  const panel = document.querySelector("#watch-pro-panel");
  if (!panel) return;
  panel.classList.toggle("hidden", !isProUser());
}

function renderProWatchLists() {
  syncProWatchPanel();
  const tokenEl = document.querySelector("#watch-pro-token-list");
  const walletEl = document.querySelector("#watch-pro-wallet-list");
  const pro = chainWatchConfig.pro || { tokens: [], wallets: [] };
  const tokens = pro.tokens || [];
  const wallets = pro.wallets || [];

  if (tokenEl) {
    tokenEl.innerHTML = tokens.length
      ? tokens
          .map(
            item => `
        <div class="watch-pro-row">
          <div>
            <strong>${escapeHtml(item.symbol || item.address?.slice(0, 8))}</strong>
            <span>${escapeHtml(item.chain)} · ${escapeHtml(item.address)}</span>
          </div>
          <button type="button" class="watch-link-btn" data-remove-pro-token="${escapeHtml(item.id)}">移除</button>
        </div>
      `
          )
          .join("")
      : `<div class="empty-state">尚未添加代币监控</div>`;
    tokenEl.querySelectorAll("[data-remove-pro-token]").forEach(btn => {
      btn.addEventListener("click", () => {
        proWatchAction({ action: "remove-token", id: btn.dataset.removeProToken }).catch(() => {});
      });
    });
  }

  if (walletEl) {
    walletEl.innerHTML = wallets.length
      ? wallets
          .map(
            item => `
        <div class="watch-pro-row">
          <div>
            <strong>${escapeHtml(item.label || item.address?.slice(0, 8))}</strong>
            <span>${escapeHtml(item.chain)} · ${escapeHtml(item.address)}</span>
          </div>
          <button type="button" class="watch-link-btn" data-remove-pro-wallet="${escapeHtml(item.id)}">移除</button>
        </div>
      `
          )
          .join("")
      : `<div class="empty-state">尚未添加钱包监控</div>`;
    walletEl.querySelectorAll("[data-remove-pro-wallet]").forEach(btn => {
      btn.addEventListener("click", () => {
        proWatchAction({ action: "remove-wallet", id: btn.dataset.removeProWallet }).catch(() => {});
      });
    });
  }
}

function openWatchPushSection() {
  setView("watch");
  requestAnimationFrame(() => {
    document.querySelector("#watch-push-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function authState() {
  return window.ChainAuth || null;
}

function authWalletAddress() {
  return authState()?.getWalletAddress?.() || null;
}

function authRequestIdentity() {
  return {
    userId: authState()?.getUserId?.() || null,
    walletAddress: authWalletAddress()
  };
}

function isWatchLoggedIn() {
  return Boolean(authState()?.isLoggedIn?.());
}

function watchLimit() {
  if (!isWatchLoggedIn()) return 0;
  return authState()?.memberLimit?.() ?? 0;
}

function watchTier() {
  if (!isWatchLoggedIn()) return "free";
  return authState()?.memberTier?.() ?? "free";
}

function membershipPlanLabel(plan) {
  if (plan === "permanent") return "永久会员";
  if (plan === "annual") return "年度会员";
  if (plan === "quarterly") return "季度会员";
  if (plan === "monthly") return "月度会员";
  return "会员";
}

function membershipTierLabel(membership) {
  if (membership?.permanent || membership?.plan === "permanent") return "永久会员";
  if (membership?.tier === "pro") return "Pro 会员";
  if (membership?.active) return membershipPlanLabel(membership.plan);
  return "普通用户";
}

function formatMembershipExpiry(iso, membership) {
  if (membership?.permanent || membership?.plan === "permanent") return "永久有效";
  if (!iso) return "--";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--";
  return date.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}

function accountIdentityMeta(user) {
  if (!user) return "已登录";
  if (user.email?.address) return `邮箱 · ${user.email.address}`;
  if (user.google?.email) return `Google · ${user.google.email}`;
  if (user.wallet?.address) return `钱包 · ${user.wallet.address}`;
  const linked = user.linkedAccounts || user.linked_accounts || [];
  const wallet = linked.find(
    item => item.type === "wallet" || item.type === "smart_wallet" || item.walletClientType
  );
  if (wallet?.address) return `钱包 · ${wallet.address}`;
  return "Privy 账户";
}

function syncProMembershipCard() {
  const card = document.querySelector("#pro-membership-card");
  const statusEl = document.querySelector("#pro-membership-status");
  const contactEl = document.querySelector("#pro-membership-contact");
  if (!card) return;

  const pro = isProUser();
  card.classList.toggle("is-active", pro);
  if (statusEl) {
    statusEl.textContent = pro
      ? "已开通 Pro · 包含代币/钱包级监控与定制服务"
      : "面向重度用户与团队 · 需联系客服开通";
  }
  if (contactEl) {
    contactEl.textContent = pro ? "咨询续费 / 定制服务 →" : "联系客服开通 Pro →";
  }
}

function syncMobileAccountPanel() {
  const guestEl = document.querySelector("#mobile-account-guest");
  const profileEl = document.querySelector("#mobile-account-profile");
  if (!guestEl || !profileEl) return;

  const auth = authState();
  const loggedIn = isWatchLoggedIn();
  guestEl.classList.toggle("hidden", loggedIn);
  profileEl.classList.toggle("hidden", !loggedIn);
  syncProMembershipCard();
  if (!loggedIn) return;

  const user = auth?.user;
  const membership = auth?.membership || {};
  const member = auth?.isMember?.();
  const limit = auth?.memberLimit?.() ?? 0;
  const selections = chainWatchConfig.selections || [];

  const identityEl = document.querySelector("#mobile-account-identity");
  const identityMetaEl = document.querySelector("#mobile-account-identity-meta");
  const tierEl = document.querySelector("#mobile-account-member-tier");
  const quotaEl = document.querySelector("#mobile-account-member-quota");
  const expiryEl = document.querySelector("#mobile-account-member-expiry");
  const watchListEl = document.querySelector("#mobile-account-watch-list");
  const membershipBtn = document.querySelector("#mobile-account-membership");

  if (identityEl) identityEl.textContent = auth?.getUserLabel?.() || "已登录";
  if (identityMetaEl) identityMetaEl.textContent = accountIdentityMeta(user);
  if (tierEl) tierEl.textContent = membershipTierLabel(membership);
  if (quotaEl) {
    quotaEl.textContent = member
      ? isProUser()
        ? `Pro 监控额度 ${selections.length} / ${limit} 条 · 含代币/钱包级定制`
        : `监控额度 ${selections.length} / ${limit} 条 · 含推送`
      : "普通用户无监控权限，开通会员后解锁";
  }
  if (expiryEl) {
    expiryEl.textContent =
      member && (membership.permanent || membership.plan === "permanent")
        ? "永久有效"
        : member && membership.expiresAt
        ? formatMembershipExpiry(membership.expiresAt, membership)
        : member
          ? "长期有效"
          : "未开通";
  }
  if (watchListEl) {
    if (!limit) {
      watchListEl.innerHTML = `<div class="mobile-account-empty">暂无监控额度</div>`;
    } else if (!selections.length) {
      watchListEl.innerHTML = `<div class="mobile-account-empty">尚未添加监控公链</div>`;
    } else {
      watchListEl.innerHTML = selections
        .map(
          item => `
        <span class="mobile-account-watch-chip">
          <strong>${escapeHtml(item.symbol)}</strong>
          <span>${escapeHtml(item.name || item.symbol)}</span>
        </span>
      `
        )
        .join("");
    }
  }
  membershipBtn?.classList.toggle("hidden", member);
  document.querySelector("#mobile-account-push")?.classList.toggle("hidden", !member);
}

function syncMemberFeatureBanners() {
  const member = isMemberUser();
  document.querySelector("#meme-member-banner")?.classList.toggle("hidden", member);
  document.querySelector("#anomaly-member-banner")?.classList.toggle("hidden", member);
  document.querySelector("#mobile-anomaly-member-banner")?.classList.toggle("hidden", member);
}

function syncPushChannelUi() {
  const member = isMemberUser();
  const push = chainWatchConfig.push || { telegram: {}, wechat: {} };
  const tgToken = document.querySelector("#watch-tg-token");
  const tgChat = document.querySelector("#watch-tg-chat");
  const wxWebhook = document.querySelector("#watch-wx-webhook");
  const tgCard = document.querySelector("#watch-tg-card");
  const wxCard = document.querySelector("#watch-wx-card");
  const tgBadge = document.querySelector("#watch-tg-badge");
  const wxBadge = document.querySelector("#watch-wx-badge");
  const pushNowBtn = document.querySelector("#watch-push-now-btn");

  if (tgToken) tgToken.value = push.telegram?.token || "";
  if (tgChat) tgChat.value = push.telegram?.chatId || "";
  if (wxWebhook) wxWebhook.value = push.wechat?.webhook || "";

  [tgToken, tgChat, wxWebhook].forEach(input => {
    if (input) input.disabled = !member;
  });
  if (pushNowBtn) pushNowBtn.disabled = !member;
  tgCard?.classList.toggle("reserved", !member);
  wxCard?.classList.toggle("reserved", !member);
  if (tgBadge) tgBadge.textContent = member ? "已解锁" : "会员";
  if (wxBadge) wxBadge.textContent = member ? "已解锁" : "会员";
}

function savePushConfig() {
  if (!isMemberUser()) return;
  chainWatchConfig.push = {
    telegram: {
      token: document.querySelector("#watch-tg-token")?.value?.trim() || "",
      chatId: document.querySelector("#watch-tg-chat")?.value?.trim() || ""
    },
    wechat: {
      webhook: document.querySelector("#watch-wx-webhook")?.value?.trim() || ""
    }
  };
  saveChainWatchConfig();
  loadChainWatch();
}

function currentPushConfigPayload() {
  return {
    telegram: {
      token: document.querySelector("#watch-tg-token")?.value?.trim() || "",
      chatId: document.querySelector("#watch-tg-chat")?.value?.trim() || ""
    },
    wechat: {
      webhook: document.querySelector("#watch-wx-webhook")?.value?.trim() || ""
    }
  };
}

async function triggerWatchPushNow() {
  const statusEl = document.querySelector("#watch-push-now-status");
  if (!isWatchLoggedIn()) {
    authState()?.showLoginModal?.();
    return;
  }
  if (!isMemberUser()) {
    authState()?.showMembershipModal?.();
    return;
  }
  const push = currentPushConfigPayload();
  if (!((push.telegram.token && push.telegram.chatId) || push.wechat.webhook)) {
    if (statusEl) statusEl.textContent = "请先填写 Telegram Bot Token + Chat ID，或微信 Webhook";
    return;
  }
  chainWatchConfig.push = push;
  saveChainWatchConfig();
  if (statusEl) statusEl.textContent = "正在推送最新监控摘要…";
  try {
    const response = await fetch("/api/push/now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...authRequestIdentity(),
        push
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "推送失败");
    if (statusEl) {
      statusEl.textContent = `已推送 ${data.count || 0} 条监控摘要，请检查 Telegram / 微信`;
    }
  } catch (error) {
    if (statusEl) statusEl.textContent = error.message || "推送失败";
  }
}

function syncWatchMembershipUi() {
  const statusEl = document.querySelector("#watch-membership-status");
  const upgradeBtn = document.querySelector("#watch-upgrade-btn");
  const gate = document.querySelector("#watch-login-gate");
  const memberGate = document.querySelector("#watch-member-gate");
  const layout = document.querySelector("#watch-layout");
  const snapshots = document.querySelector("#watch-snapshots");
  const loggedIn = isWatchLoggedIn();
  const member = authState()?.isMember?.();
  const limit = watchLimit();
  const mobile = isMobileLayout();

  if (gate) gate.classList.toggle("hidden", loggedIn);
  if (memberGate) memberGate.classList.toggle("hidden", !loggedIn || member);
  const canUseWatch = loggedIn && member;
  if (layout) layout.classList.toggle("hidden", !canUseWatch);
  if (snapshots) snapshots.classList.toggle("hidden", !canUseWatch);

  syncPushChannelUi();
  syncMemberFeatureBanners();
  syncProWatchPanel();
  renderProWatchLists();

  if (!statusEl) {
    syncMobileAccountPanel();
    syncUpcomingWatchControls();
    return;
  }
  if (!loggedIn) {
    statusEl.textContent = "请先登录";
    upgradeBtn?.classList.add("hidden");
    syncMobileAccountPanel();
    syncUpcomingWatchControls();
    return;
  }
  if (member) {
    const membership = authState()?.membership || {};
    const tierLabel = membershipTierLabel(membership);
    const expireText =
      membership.permanent || membership.plan === "permanent"
        ? " · 永久有效"
        : membership.expiresAt
          ? ` · 至 ${new Date(membership.expiresAt).toLocaleDateString("zh-CN")}`
          : "";
    statusEl.textContent = isProUser()
      ? `${tierLabel} · ${limit} 条额度 · 含代币/钱包定制${expireText}`
      : `${tierLabel} · ${limit} 条监控额度${expireText}`;
    upgradeBtn?.classList.add("hidden");
    syncMobileAccountPanel();
    syncUpcomingWatchControls();
    return;
  }
  statusEl.textContent = "普通用户 · 无监控权限";
  upgradeBtn?.classList.remove("hidden");
  syncMobileAccountPanel();
  syncUpcomingWatchControls();
}

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0
});

const number = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0
});

function normalizedPctValue(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatPctNumber(value) {
  const parsed = normalizedPctValue(value);
  if (parsed === null) return null;
  const digits = Math.abs(parsed) > 0 && Math.abs(parsed) < 1 ? 2 : 1;
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    signDisplay: "exceptZero"
  }).format(parsed);
}

function formatUsd(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return SOURCE_PENDING_TEXT;
  const n = Number(value);
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return currency.format(n);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function panelEmptyMessage(panels, key) {
  const panel = panels?.[key];
  if (!panel || panel.ready !== false) return null;
  if (panel.ready === false) return "数据源同步中";
  if (panel?.ready) return null;
  return "暂无数据";
}

const MEME_REFRESH_MS = LIGHT_REFRESH_MS;
const MEME_CHAIN_LABELS = {
  eth: "Ethereum",
  ethereum: "Ethereum",
  base: "Base",
  solana: "Solana",
  bsc: "BNB Chain",
  arbitrum: "Arbitrum",
  polygon_pos: "Polygon",
  polygon: "Polygon",
  avax: "Avalanche",
  optimism: "Optimism",
  "sui-network": "Sui",
  linea: "Linea",
  zksync: "zkSync",
  mantle: "Mantle",
  ton: "TON",
  blast: "Blast",
  scroll: "Scroll",
  berachain: "Berachain",
  ftm: "Fantom",
  cro: "Cronos",
  xdai: "Gnosis",
  celo: "Celo",
  moonbeam: "Moonbeam",
  metis: "Metis",
  boba: "Boba",
  mode: "Mode",
  zora: "Zora",
  hyperliquid: "Hyperliquid",
  tron: "Tron",
  aurora: "Aurora",
  kava: "Kava",
  manta: "Manta",
  opbnb: "opBNB",
  "sei-network": "Sei",
  core: "Core",
  pulsechain: "PulseChain"
};

function memeChainLabel(chain) {
  const key = String(chain || "").toLowerCase();
  return MEME_CHAIN_LABELS[key] || chain || "Unknown";
}

function memeTierLabel(tier) {
  if (tier === "new") return "新主网";
  if (tier === "cold") return "冷门";
  if (tier === "emerging") return "新兴";
  if (tier === "upcoming") return "待上线";
  return null;
}

function memeMetricLabel(item) {
  return [
    `成交额${formatUsd(item.volume24h)}`,
    `市值${formatUsd(item.marketCapUsd)}`,
    `24h ${formatPct(item.priceChange24h)}`,
    `量能 +${Number(item.volumeSurgePct || 0).toFixed(0)}%`
  ].join(" · ");
}

function memeDexscreenerUrl(item) {
  const sourceUrl = String(item?.sourceUrl || "").trim();
  if (/^https?:\/\/(www\.)?dexscreener\.com\//i.test(sourceUrl)) {
    return sourceUrl;
  }
  const chain = String(item?.chain || "").trim().toLowerCase();
  const address = String(item?.pairAddress || item?.contractAddress || "").trim();
  if (!chain || !address) return sourceUrl || "https://dexscreener.com";
  return `https://dexscreener.com/${encodeURIComponent(chain)}/${encodeURIComponent(address)}`;
}

function toggleAlertHighlight(selector, active) {
  document.querySelectorAll(selector).forEach(node => {
    node.classList.toggle("alert-highlight", Boolean(active));
  });
}

function renderMemeMonitor(data) {
  const el = document.querySelector("#meme-monitor-list");
  const pageEl = document.querySelector("#mobile-meme-page-list");
  const metaEl = document.querySelector("#meme-monitor-meta");
  const pageMetaEl = document.querySelector("#mobile-meme-page-meta");
  const countEl = document.querySelector("#meme-monitor-count");
  const pageCountEl = document.querySelector("#mobile-meme-page-count");
  const listTargets = [el, pageEl].filter(Boolean);
  if (!listTargets.length && !metaEl && !pageMetaEl) return;
  const rows = data?.items || [];
  toggleAlertHighlight(".watchlist", rows.length > 0);
  toggleAlertHighlight(".mobile-meme-panel", rows.length > 0);
  if (countEl) countEl.textContent = String(rows.length);
  if (pageCountEl) pageCountEl.textContent = String(rows.length);
  const summaryText = (() => {
    const dexChains = data?.meta?.dexChainCount ?? data?.meta?.scannedChains;
    const chainsScanned = data?.meta?.dexChainsScanned ?? dexChains;
    const uniqueChains = data?.meta?.uniqueChains ?? 0;
    const scanPage = data?.meta?.dexScanPage;
    const scanPages = data?.meta?.dexScanPages;
    const fullScan = data?.meta?.dexFullScan;
    const pageHint = fullScan
      ? " · 全量"
      : scanPages && scanPages > 1
        ? ` · 轮询 ${scanPage}/${scanPages}`
        : "";
    const focus = dexChains
      ? `市值 < $2000万 · 已扫 ${chainsScanned} 条公链${pageHint} · 命中 ${uniqueChains} 条 · 展示 ${rows.length} 币`
      : "冷门 meme · 市值 < $2000万";
    return data?.generatedAt
      ? `${focus} · ${new Date(data.generatedAt).toLocaleTimeString("zh-CN", { hour12: false })}`
      : "冷门 meme · 市值 < $2000万";
  })();
  if (metaEl) metaEl.textContent = summaryText;
  if (pageMetaEl) pageMetaEl.textContent = summaryText;
  if (!rows.length) {
    const emptyHtml = `<div class="empty-state">暂未扫到符合规则的冷门 meme（市值&lt; $2000万，已排除稳定币 / Gas），下一轮扫描继续中</div>`;
    listTargets.forEach(target => {
      target.innerHTML = emptyHtml;
    });
    return;
  }
  const displayLimit = data?.meta?.displayLimit ?? 48;
  const rowsHtml = rows
    .slice(0, displayLimit)
    .map(item => {
      const chainLabel = memeChainLabel(item.chainName || item.chain);
      const tier = memeTierLabel(item.chainTier);
      const tierBadge = tier ? `<span class="meme-tier-badge ${escapeHtml(item.chainTier || "")}">${escapeHtml(tier)}</span>` : "";
      const ageHint =
        item.chainTier === "new" && item.ageDays != null ? ` · ${item.ageDays}天前上线` : "";
      const dexUrl = memeDexscreenerUrl(item);
      return `
      <article class="chain-row meme-monitor-row">
        <a
          class="meme-monitor-link"
          href="${escapeHtml(dexUrl)}"
          target="_blank"
          rel="noopener noreferrer"
          title="在 Dexscreener 查看 ${escapeHtml(item.tokenSymbol || "代币")}"
        >
          <div class="meme-monitor-copy">
            <div class="meme-monitor-head">
              <strong class="meme-token">${escapeHtml(item.tokenSymbol)}</strong>
              <span class="meme-chain">${escapeHtml(chainLabel)}${escapeHtml(ageHint)}</span>
              ${tierBadge}
        </div>
            <span class="meme-metrics">${escapeHtml(memeMetricLabel(item))}</span>
            <span class="meme-surge-tag">${
              item.surgeTier === "triple"
                ? "三重暴增 · 涨幅 / 持币 / 成交额 ≥30%"
                : item.surgeTier === "dual"
                  ? "双重暴增 · 2/3 指标 ≥30%"
                  : item.surgeTier === "mover"
                    ? `强势波动 · 24h 涨幅 ≥5% · 成交额 ${formatUsd(item.volume24h)}`
                    : `链上热门 · 24h ${item.priceChange24h >= 0 ? "+" : ""}${Number(item.priceChange24h || 0).toFixed(1)}% · 成交额 ${formatUsd(item.volume24h)}`
            }</span>
      </div>
        </a>
        <button class="upcoming-badge fresh meme-copy-btn" type="button" data-contract="${escapeHtml(item.contractAddress)}" data-symbol="${escapeHtml(item.tokenSymbol)}" title="复制合约地址">复制</button>
      </article>
    `;
    })
    .join("");
  listTargets.forEach(target => {
    target.innerHTML = rowsHtml;
    bindMemeCopyButtons(target);
  });
}

function bindMemeCopyButtons(container) {
  container?.querySelectorAll(".meme-copy-btn[data-contract]").forEach(btn => {
    btn.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      pendingContractCopy = {
        address: btn.dataset.contract,
        symbol: btn.dataset.symbol || "TOKEN"
      };
      showContractCopyWarning();
    });
  });
}

function showContractCopyWarning() {
  document.querySelector("#contract-copy-modal")?.classList.remove("hidden");
}

function hideContractCopyWarning() {
  document.querySelector("#contract-copy-modal")?.classList.add("hidden");
}

function showWalletLoginWarning() {
  document.querySelector("#wallet-login-warning-modal")?.classList.remove("hidden");
}

function hideWalletLoginWarning() {
  document.querySelector("#wallet-login-warning-modal")?.classList.add("hidden");
}

function proceedWalletLogin() {
  hideWalletLoginWarning();
  document.querySelector("#auth-btn")?.click();
}

async function copyPendingContract() {
  if (!pendingContractCopy?.address) return;
  const value = pendingContractCopy.address;
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
  } else {
    const input = document.createElement("textarea");
    input.value = value;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    document.execCommand("copy");
    input.remove();
  }
  pendingContractCopy = null;
  hideContractCopyWarning();
}

function newChainAgeBadge(ageDays) {
  if (ageDays == null) return "新主网";
  if (ageDays <= 7) return `${ageDays}天内上线`;
  if (ageDays <= 30) return `${ageDays}天前上线`;
  return `${ageDays}天前`;
}

function newChainAddPayload(chain) {
  return encodeURIComponent(
    JSON.stringify({
      chainId: chain.chainId,
      name: chain.name,
      tokenSymbol: chain.tokenSymbol,
      rpcUrls: chain.rpcUrls || [],
      explorerUrl: chain.explorerUrl,
      nativeCurrency: chain.nativeCurrency,
      chainlistUrl: chain.chainlistUrl
    })
  );
}

async function requestAddChain(chain) {
  if (!chain?.chainId) {
    if (chain?.chainlistUrl) window.open(chain.chainlistUrl, "_blank", "noopener");
    return;
  }
  const hexId = `0x${Number(chain.chainId).toString(16)}`;
  const currency = chain.nativeCurrency || {};
  const params = {
    chainId: hexId,
    chainName: chain.name,
    nativeCurrency: {
      name: currency.name || chain.tokenSymbol || "ETH",
      symbol: currency.symbol || chain.tokenSymbol || "ETH",
      decimals: Number.isFinite(Number(currency.decimals)) ? Number(currency.decimals) : 18
    },
    rpcUrls: (chain.rpcUrls || []).filter(Boolean).slice(0, 2),
    blockExplorerUrls: chain.explorerUrl ? [chain.explorerUrl] : []
  };
  if (!params.rpcUrls.length) {
    window.open(chain.chainlistUrl || `https://chainlist.org/chain/${chain.chainId}`, "_blank", "noopener");
    return;
  }
  if (!window.ethereum?.request) {
    window.open(chain.chainlistUrl || `https://chainlist.org/chain/${chain.chainId}`, "_blank", "noopener");
    return;
  }
  try {
    await window.ethereum.request({ method: "wallet_addEthereumChain", params: [params] });
  } catch {
    window.open(chain.chainlistUrl || `https://chainlist.org/chain/${chain.chainId}`, "_blank", "noopener");
  }
}

function bindNewChainActions(root) {
  if (!root) return;
  root.querySelectorAll("[data-add-chain]").forEach(btn => {
    btn.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      try {
        const chain = JSON.parse(decodeURIComponent(btn.getAttribute("data-add-chain") || ""));
        await requestAddChain(chain);
      } catch {
        // ignore malformed payload
      }
    });
  });
}

function buildNewChainCard(chain) {
  const ageBadge = newChainAgeBadge(chain.ageDays);
  const meta = [
    chain.chainId ? `Chain ID ${chain.chainId}` : null,
    chain.intro || null
  ]
    .filter(Boolean)
    .join(" · ");
  const vol = Number(chain.dexVolume24h || 0);
  const addPayload = newChainAddPayload(chain);
  const explorerLink = chain.explorerUrl
    ? `<a class="new-chain-link" href="${escapeHtml(chain.explorerUrl)}" target="_blank" rel="noopener">区块浏览器</a>`
    : `<span class="new-chain-link disabled">区块浏览器</span>`;
  const websiteLink = chain.websiteUrl
    ? `<a class="new-chain-link" href="${escapeHtml(chain.websiteUrl)}" target="_blank" rel="noopener">主网官网</a>`
    : `<span class="new-chain-link disabled">主网官网</span>`;

  return `
      <div class="new-chain-row">
        <div class="new-chain-top">
          <strong>${escapeHtml(chain.name)}</strong>
          <span>${formatUsd(chain.tvl)}</span>
        </div>
      <p class="new-chain-meta">
        <span class="mini-badge">新主网</span>
        <span class="mini-badge">${escapeHtml(ageBadge)}</span>
        <span class="new-chain-meta-text">${escapeHtml(meta || "暂无 Chain ID")}</span>
      </p>
      <dl>
        <dt>主网起始</dt>
        <dd>${chain.mainnetSince ? new Date(chain.mainnetSince).toLocaleDateString("zh-CN") : "未知"}</dd>
        <dt>DEX 24h 成交</dt>
        <dd>${formatUsd(vol)}</dd>
        </dl>
      <div class="new-chain-actions">
        <button type="button" class="primary-btn compact add-chain-btn" data-add-chain="${addPayload}" ${chain.chainId ? "" : "disabled"}>一键添加网络</button>
        ${explorerLink}
        ${websiteLink}
      </div>
    </div>
  `;
}

function renderNewChains(chains, panels) {
  const el = document.querySelector("#new-chain-list");
  const emptyMsg = panelEmptyMessage(panels, "discover");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!chains.length) {
    el.innerHTML = `<div class="empty-state">近 90 天内暂无新主网/div>`;
    return;
  }

  el.innerHTML = chains
    .map(chain => buildNewChainCard(chain))
    .join("");
  bindNewChainActions(el);
}

function filteredChainDex(rows) {
  if (poolFilter === "core") return rows.filter(row => row.segment === "core" || !row.isNew);
  if (poolFilter === "new") return rows.filter(row => row.segment === "new" || row.isNew);
  return rows;
}

function renderChainDexInflow(rows, targetId, panels) {
  const el = document.querySelector(targetId);
  const emptyMsg = panelEmptyMessage(panels, "pools");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  const list = filteredChainDex(rows || []);
  if (!list.length) {
    el.innerHTML = `<div class="empty-state">暂无 DEX 24h 数据/div>`;
    return;
  }

  el.innerHTML = list
    .map(row => {
      const badge = row.isNew
        ? row.ageDays != null
          ? `  ${row.ageDays}`
          : "新主网"
        : "主流公链";
      const dexRows = (row.topDexes || [])
        .map(dex => {
          const delta = dexDayChangeMeta(dex.change1d);
      return `
          <div class="chain-dex-item">
            <span class="chain-dex-rank">#${dex.rank}</span>
            <div class="chain-dex-copy">
              <strong>${escapeHtml(dex.name)}</strong>
              <span>${formatUsd(dex.volume24h)}</span>
          </div>
            <span class="chain-dex-delta ${delta.className}" title="${escapeHtml(delta.title)}">${escapeHtml(delta.text)}</span>
          </div>
        `;
        })
        .join("");
      return `
        <article class="chain-dex-card">
          <div class="chain-dex-head">
          <div>
              <strong>${escapeHtml(row.chainSymbol || row.chainName)}</strong>
              <span>${escapeHtml(row.chainName)} · 24h 成交额${formatUsd(row.totalVolume24h)}</span>
          </div>
            <span class="mini-badge ${row.isNew ? "fresh" : ""}">${badge}</span>
          </div>
          <div class="chain-dex-list">${dexRows}</div>
        </article>
      `;
    })
    .join("");
}

function monitorCarouselText(item) {
  if (typeof item === "string") return item;
  if (item?.headline) return item.headline;
  if (item?.title) return item.title;
  if (item?.detail && item?.title) return `${item.title} · ${item.detail}`;
  return anomalyHeadlineText(item);
}

function monitorEventBucket(item) {
  if (item?.kind === "tvl") return "tvl";
  if (item?.kind === "dex") return "dex";
  if (item?.kind === "fees") return "fees";
  if (item?.kind === "bridge") return "bridge";
  if (item?.kind === "alpha") return "alpha";
  if (item?.signalKind === "dual" || item?.metric === "Early Alpha") return "dual";
  if (item?.metric === "TVL" || item?.metric === "DeFi TVL") return "tvl";
  if (item?.metric === "DEX") return "dex";
  if (item?.metric === "Fees") return "fees";
  return "other";
}

function collectMonitorCarouselEvents() {
  const buckets = { dual: [], tvl: [], dex: [], fees: [], bridge: [], alpha: [], other: [] };
  const seen = new Set();

  const pushBucket = (bucket, text) => {
    const normalized = String(text || "").trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    buckets[bucket].push(normalized);
  };

  sortAnomaliesForDisplay(dashboardData?.anomalies || []).forEach(item => {
    pushBucket(monitorEventBucket(item), monitorCarouselText(item));
  });

  (chainWatchData?.pushFeed || []).forEach(item => {
    const bucket = monitorEventBucket(item);
    pushBucket(buckets[bucket] ? bucket : "other", monitorCarouselText(item));
  });

  const order = ["dual", "alpha", "tvl", "dex", "fees", "bridge", "other"];
  const events = [];
  let progress = true;
  while (progress) {
    progress = false;
    for (const key of order) {
      if (!buckets[key].length) continue;
      events.push(buckets[key].shift());
      progress = true;
    }
  }

  return events;
}

function renderMobileMonitorEventCarousel() {
  const track = document.querySelector("#mobile-watch-event-track");
  if (!track) return;

  const events = collectMonitorCarouselEvents();
  const fallback = "公链监控扫描中 · 等待新事件";
  const line = events.length ? events.join("  ·  ") : fallback;
  document.querySelector("#mobile-watch-event-card")?.classList.toggle("alert-highlight", events.length > 0);
  track.innerHTML = `
    <span class="m-h5-event-row">${escapeHtml(line)}</span>
    <span class="m-h5-event-row" aria-hidden="true">${escapeHtml(line)}</span>
  `;

  const durationSec = Math.max(28, Math.min(80, line.length * 0.45));
  track.style.animationDuration = `${durationSec}s`;
}

function renderPushFeed(items, targetId, emptyText) {
  const el = document.querySelector(targetId);
  if (!el) return;
  const rows = items || [];
  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyText || "暂无推送")}</div>`;
    return;
  }
  el.innerHTML = rows
    .map(
      item => `
      <div class="alert-row linkish">
        <span class="alert-dot ${item.kind === "alpha" || item.kind === "upcoming-mainnet" ? "cyan" : ""}"></span>
          <div>
          <strong>${escapeHtml(item.title)}</strong>
          ${item.detail ? `<span>${escapeHtml(item.detail)}</span>` : ""}
          </div>
      </div>
    `
    )
    .join("");
}

function formatPct(value) {
  const formatted = formatPctNumber(value);
  if (formatted === null) return SOURCE_PENDING_TEXT;
  return `${formatted}%`;
}

function dexDayChangeMeta(change1d) {
  const value = normalizedPctValue(change1d);
  if (value === null) {
    return { text: SOURCE_PENDING_TEXT, className: "flat", title: "较昨日数据源未返回" };
  }
  if (value === 0) {
    return { text: "0%", className: "flat", title: "较昨日基本持平" };
  }
  if (value > 0) {
    return {
      text: `增 ${value.toFixed(1)}%`,
      className: "up",
      title: `较昨日增加 ${value.toFixed(1)}%`
    };
  }
  return {
    text: `减 ${Math.abs(value).toFixed(1)}%`,
    className: "down",
    title: `较昨日减少 ${Math.abs(value).toFixed(1)}%`
  };
}

function formatDayChangeLabel(change1d, prefix = "1d") {
  const value = normalizedPctValue(change1d);
  if (value === null) {
    return { text: `${prefix} ${SOURCE_PENDING_TEXT}`, className: "flat", title: "较昨日数据源未返回" };
  }
  const className = value > 0 ? "up" : value < 0 ? "down" : "flat";
  const direction = value > 0 ? "增加" : value < 0 ? "减少" : "持平";
  const formatted = formatPctNumber(value);
  return {
    text: `${prefix} ${formatted}%`,
    className,
    title: `较昨日${direction} ${Math.abs(value).toFixed(2)}%`
  };
}

function renderDayChange(change1d, prefix = "1d") {
  const delta = formatDayChangeLabel(change1d, prefix);
  return `<span class="detail-change ${delta.className}" title="${escapeHtml(delta.title)}">${escapeHtml(delta.text)}</span>`;
}

function syncWatchPickerOptions() {
  const picker = document.querySelector("#watch-chain-picker");
  if (!picker) return;
  const pool = new Map();
  for (const chain of dashboardData?.chains || []) {
    pool.set(chain.symbol, { symbol: chain.symbol, name: chain.label || chain.symbol });
  }
  for (const chain of dashboardData?.tvlRanking || []) {
    const symbol = chain.tokenSymbol || chain.name;
    if (!pool.has(symbol)) pool.set(symbol, { symbol, name: chain.name });
  }
  const selected = new Set((chainWatchConfig.selections || []).map(item => item.symbol));
  picker.innerHTML = [...pool.values()]
    .filter(item => !selected.has(item.symbol))
    .slice(0, 80)
    .map(item => `<option value="${escapeHtml(item.symbol)}">${escapeHtml(item.symbol)} · ${escapeHtml(item.name)}</option>`)
    .join("");
  if (!picker.options.length) {
    picker.innerHTML = `<option value="">暂无可添加公链/option>`;
  }
}

function watchSelectionKey(item) {
  if (item?.chainId != null) return `id:${item.chainId}`;
  return String(item?.symbol || "").trim().toUpperCase();
}

let watchCustomResolveTimer = null;
let watchCustomResolvedChain = null;

function getWatchCustomFormValues() {
  return {
    chainId: document.querySelector("#watch-custom-chainid")?.value?.trim() || "",
    symbol: document.querySelector("#watch-custom-symbol")?.value?.trim() || "",
    name: document.querySelector("#watch-custom-name")?.value?.trim() || "",
    rpcUrls: document.querySelector("#watch-custom-rpc")?.value?.trim() || "",
    explorerUrl: document.querySelector("#watch-custom-explorer")?.value?.trim() || "",
    websiteUrl: document.querySelector("#watch-custom-website")?.value?.trim() || ""
  };
}

function fillWatchCustomForm(chain = {}) {
  const chainIdEl = document.querySelector("#watch-custom-chainid");
  const symbolEl = document.querySelector("#watch-custom-symbol");
  const nameEl = document.querySelector("#watch-custom-name");
  const rpcEl = document.querySelector("#watch-custom-rpc");
  const explorerEl = document.querySelector("#watch-custom-explorer");
  const websiteEl = document.querySelector("#watch-custom-website");
  if (chainIdEl && chain.chainId != null) chainIdEl.value = String(chain.chainId);
  if (symbolEl && chain.symbol) symbolEl.value = chain.symbol;
  if (nameEl && chain.name) nameEl.value = chain.name;
  if (rpcEl && chain.rpcUrls?.length) rpcEl.value = chain.rpcUrls.join(", ");
  if (explorerEl && chain.explorerUrl) explorerEl.value = chain.explorerUrl;
  if (websiteEl && chain.websiteUrl) websiteEl.value = chain.websiteUrl;
}

function renderWatchCustomPreview(chain) {
  const preview = document.querySelector("#watch-custom-preview");
  if (!preview) return;
  if (!chain?.name && !chain?.symbol) {
    preview.classList.add("hidden");
    preview.innerHTML = "";
    return;
  }
  const sources = (chain.sources || []).join(" · ") || "手动填写";
  const rpcText = (chain.rpcUrls || []).slice(0, 2).join(" · ") || "--";
  const rpcHint =
    chain.rpcVerified === true
      ? "RPC 已验证"
      : chain.rpcVerified === false
        ? "RPC 与 Chain ID 不匹配"
        : "";
  preview.classList.remove("hidden");
  preview.innerHTML = `
    <strong>已识别：${escapeHtml(chain.name || chain.symbol)} (${escapeHtml(chain.symbol || "--")})</strong>
    <span>Chain ID ${escapeHtml(String(chain.chainId ?? "--"))} · 来源 ${escapeHtml(sources)}</span>
    <span>RPC ${escapeHtml(rpcText)}${rpcHint ? ` · ${escapeHtml(rpcHint)}` : ""}</span>
    ${chain.explorerUrl ? `<span>浏览器 ${escapeHtml(chain.explorerUrl)}</span>` : ""}
  `;
}

function setWatchCustomStatus(text, isError = false) {
  const statusEl = document.querySelector("#watch-custom-status");
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}

function showWatchCustomModal() {
  requireMemberAction(() => {
    watchCustomResolvedChain = null;
    document.querySelector("#watch-custom-modal")?.classList.remove("hidden");
    setWatchCustomStatus("填写 Chain ID 后自动识别公链");
    document.querySelector("#watch-custom-preview")?.classList.add("hidden");
  });
}

function hideWatchCustomModal() {
  document.querySelector("#watch-custom-modal")?.classList.add("hidden");
}

async function previewWatchCustomChain() {
  const values = getWatchCustomFormValues();
  if (!values.chainId && !values.name) {
    watchCustomResolvedChain = null;
    document.querySelector("#watch-custom-preview")?.classList.add("hidden");
    return;
  }
  setWatchCustomStatus("正在识别公链…");
  try {
    const response = await fetch("/api/watch/resolve-chain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...authRequestIdentity(), ...values })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "识别失败");
    watchCustomResolvedChain = data.chain;
    fillWatchCustomForm(data.chain);
    renderWatchCustomPreview(data.chain);
    setWatchCustomStatus(data.chain.recognized ? "公链已识别，确认无误后点击导入并监控" : "未在 Chainlist 命中，将按你填写的内容导入");
  } catch (error) {
    watchCustomResolvedChain = null;
    renderWatchCustomPreview(null);
    setWatchCustomStatus(error.message || "识别失败", true);
  }
}

function scheduleWatchCustomPreview() {
  clearTimeout(watchCustomResolveTimer);
  watchCustomResolveTimer = setTimeout(() => {
    previewWatchCustomChain();
  }, 450);
}

async function submitWatchCustomChain() {
  requireMemberAction(async () => {
    const limit = watchLimit();
    const selections = chainWatchConfig.selections || [];
    if (!limit) return;
    if (selections.length >= limit) {
      setWatchCustomStatus(`监控额度已满（${limit} 条）`, true);
      return;
    }
    setWatchCustomStatus("正在导入…");
    try {
      const values = getWatchCustomFormValues();
      if (!values.chainId && !values.name) throw new Error("请填写 Chain ID 或网络名称");
      const response = await fetch("/api/watch/resolve-chain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...authRequestIdentity(), ...values })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "导入失败");
      const chain = data.chain;
      const entry = {
        custom: true,
        chainId: chain.chainId ?? null,
        symbol: chain.symbol,
        name: chain.name,
        rpcUrls: chain.rpcUrls || [],
        explorerUrl: chain.explorerUrl || null,
        websiteUrl: chain.websiteUrl || null,
        nativeCurrency: chain.nativeCurrency || null
      };
      const key = watchSelectionKey(entry);
      if ((chainWatchConfig.selections || []).some(item => watchSelectionKey(item) === key)) {
        throw new Error("该公链已在监控列表中");
      }
      chainWatchConfig.selections = [...(chainWatchConfig.selections || []), entry];
      saveChainWatchConfig();
      syncWatchPickerOptions();
      renderWatchSelectedChips();
      loadChainWatch();
      hideWatchCustomModal();
    } catch (error) {
      setWatchCustomStatus(error.message || "导入失败", true);
    }
  });
}

function renderWatchSelectedChips() {
  const el = document.querySelector("#watch-selected-chips");
  const quota = document.querySelector("#watch-quota-chip");
  const limit = watchLimit();
  const selections = chainWatchConfig.selections || [];
  if (quota) quota.textContent = `${selections.length} / ${limit} 额度`;
  if (!el) return;
  if (!limit) {
    el.innerHTML = `<div class="empty-state">${isWatchLoggedIn() ? "暂无监控额度，请先开通会员" : "请先登录"}</div>`;
    return;
  }
  if (!selections.length) {
    el.innerHTML = `<div class="empty-state">尚未添加</div>`;
    return;
  }
  el.innerHTML = selections
    .map(
      item => `
      <span class="watch-chip">
        <strong>${escapeHtml(item.symbol)}</strong>
        <span>${escapeHtml(item.name || item.symbol)}</span>
        ${item.custom ? `<span class="chip-tag">自定义</span>` : ""}
        <button type="button" data-remove-watch="${escapeHtml(item.symbol)}" data-remove-chain-id="${item.chainId ?? ""}" aria-label="remove">×</button>
      </span>
    `
    )
    .join("");
  el.querySelectorAll("[data-remove-watch]").forEach(btn => {
    btn.addEventListener("click", () => {
      const symbol = btn.dataset.removeWatch;
      const chainId = btn.dataset.removeChainId;
      chainWatchConfig.selections = (chainWatchConfig.selections || []).filter(row => {
        if (chainId && String(row.chainId) === String(chainId)) return false;
        return row.symbol !== symbol;
      });
      saveChainWatchConfig();
      syncWatchPickerOptions();
      renderWatchSelectedChips();
      loadChainWatch();
    });
  });
  syncMobileAccountPanel();
}

function renderWatchSnapshots(snapshots, panels) {
  const el = document.querySelector("#watch-snapshots");
  if (!el) return;
  const emptyMsg = panelEmptyMessage(panels, "chainWatch");
  const rows = snapshots || [];
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">暂无监控公链</div>`;
    return;
  }
  el.innerHTML = rows
    .map(snap => {
      const m = snap.metrics || {};
      const bridges = (snap.bridges || [])
        .slice(0, 3)
        .map(b => `<li>${escapeHtml(b.name)} · TVL ${formatUsd(b.tvl)}</li>`)
        .join("");
      const tokens = (snap.alphaTokens || [])
        .slice(0, 10)
        .map(
          token => `
          <div class="watch-token-row">
          <div>
              <strong>${escapeHtml(token.symbol)}</strong>
              <span>${formatUsd(token.volume24h)} · ${formatPct(token.priceChange24h)}</span>
          </div>
            <span class="mini-badge ${token.tags?.includes("surge") ? "fresh" : ""}">${escapeHtml((token.tags || []).join(" · "))}</span>
        </div>
        `
        )
        .join("");
      return `
        <article class="watch-snapshot-card">
          <div class="watch-snapshot-head">
            <div>
              <strong>${escapeHtml(snap.symbol)}</strong>
              <span>${escapeHtml(snap.name)}</span>
            </div>
          </div>
          <div class="watch-metric-grid">
            <div><span>TVL</span><strong>${formatUsd(m.tvl)}</strong><small>${formatPct(m.tvlChange1d)}</small></div>
            <div><span>DEX 24h</span><strong>${formatUsd(m.dexVolume24h)}</strong><small>${formatPct(m.dexChange1d)}</small></div>
            <div><span>Fees 24h</span><strong>${formatUsd(m.fees24h)}</strong><small>${formatPct(m.feesChange1d)}</small></div>
            <div><span>DeFi 协议</span><strong>${m.defiProtocols ?? SOURCE_PENDING_TEXT}</strong></div>
            <div><span>稳定币深度</span><strong>${formatUsd(m.stablecoinUsd)}</strong><small>流量</small></div>
          </div>
          <div class="watch-subsection">
            <h4>跨链</h4>
            ${bridges ? `<ul class="watch-bridge-list">${bridges}</ul>` : `<div class="empty-state">暂无跨链桥数</div>`}
          </div>
          <div class="watch-subsection">
            <h4>DEX 丢级市场热?Top10</h4>
            <div class="watch-token-list">${tokens || `<div class="empty-state">暂无热点代币数据</div>`}</div>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderChainWatch(data) {
  if (!data) return;
  const panels = data.panels || {};
  const pushFeed = data.pushFeed || [];
  document.querySelector("#watch-push-count").textContent = String(pushFeed.length);
  document.querySelector("#watch-preview-count").textContent = String(pushFeed.length);
  renderPushFeed(pushFeed, "#watch-push-feed", "暂无推送");
  renderPushFeed(pushFeed.slice(0, 6), "#watch-preview-feed", "暂无推送");
  renderWatchSnapshots(data.snapshots || [], panels);
  renderMobileMonitorEventCarousel();
}

async function loadChainWatch() {
  if (!running || !isWatchLoggedIn() || !isMemberUser()) {
    syncWatchMembershipUi();
    return;
  }
  try {
    const response = await fetch("/api/chain-watch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        ...authRequestIdentity(),
        tier: watchTier(),
        selections: chainWatchConfig.selections || [],
        upcomingSubscriptions: chainWatchConfig.upcomingSubscriptions || [],
        watchUpcomingMainnets: Boolean(chainWatchConfig.watchUpcomingMainnets),
        push: chainWatchConfig.push || {}
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    chainWatchData = data;
    renderChainWatch(data);
  } catch {
    // keep previous watch state
  }
}

function renderUpcomingMainnets(rows, panels) {
  const el = document.querySelector("#upcoming-table");
  if (!el) return;
  const emptyMsg = panelEmptyMessage(panels, "upcoming");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">暂无待上线主网，扫描继续中</div>`;
    return;
  }

  el.innerHTML = rows
    .map(item => {
      const badge =
        item.segment === "scheduled"
          ? item.daysUntilLaunch === 0
            ? "今日"
            : item.daysUntilLaunch != null
              ? `${item.daysUntilLaunch} 天后`
              : "已排期"
          : item.segment === "incubating"
            ? "日期待定"
            : item.status || "待上线";
      const dateLabel = formatUpcomingDateLabel(item);
      const meta = [
        item.chainId ? `Chain ID ${item.chainId}` : "无 Chain ID",
        item.evidence || item.intro || null
      ]
        .filter(Boolean)
        .join(" · ");
      const subscribed = isUpcomingSubscribed(item);
      const subLabel = subscribed ? "已订阅" : "订阅";
      const subClass = subscribed ? "upcoming-subscribe-btn active" : "upcoming-subscribe-btn";
      return `
      <div class="detail-row upcoming-row">
        <a class="upcoming-row-link" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener">
        <div>
            <strong>${escapeHtml(item.name)}</strong>
            <span>
              <span class="mini-badge ${item.segment === "scheduled" ? "fresh" : ""}">${escapeHtml(badge)}</span>
              ${escapeHtml(meta)}
            </span>
        </div>
          <div class="detail-right">
            <strong>${escapeHtml(dateLabel)}</strong>
      </div>
        </a>
        <button type="button" class="${subClass}" data-upcoming-key="${escapeHtml(upcomingRowKey(item))}">${subLabel}</button>
      </div>
    `;
    })
    .join("");

  el.querySelectorAll("[data-upcoming-key]").forEach(btn => {
    btn.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      const key = btn.dataset.upcomingKey;
      const item = rows.find(row => upcomingRowKey(row) === key);
      if (item) toggleUpcomingSubscription(item);
    });
  });
}

function renderDiscover(chains, panels) {
  const el = document.querySelector("#discover-table");
  const emptyMsg = panelEmptyMessage(panels, "discover");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!chains.length) {
    el.innerHTML = `<div class="empty-state">暂无新主网数据</div>`;
    return;
  }

  el.innerHTML = chains
    .map(chain => buildNewChainCard(chain))
    .join("");
  bindNewChainActions(el);
}

function renderTvl(ranking, panels) {
  const el = document.querySelector("#tvl-table");
  const emptyMsg = panelEmptyMessage(panels, "tvl");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!ranking.length) {
    el.innerHTML = `<div class="empty-state">暂无 TVL 排行数据</div>`;
    return;
  }

  el.innerHTML = ranking
    .map(
      item => `
      <a class="detail-row" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener">
        <div>
          <strong>#${item.rank} ${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.tokenSymbol || "-")}${item.chainId ? ` · Chain ID ${escapeHtml(item.chainId)}` : ""}</span>
        </div>
        <div class="detail-right">
          <strong>${formatUsd(item.tvl)}</strong>
          ${renderDayChange(item.change1d)}
        </div>
      </a>
    `
    )
    .join("");
}

function renderProtocols(protocols, panels) {
  const el = document.querySelector("#protocol-table");
  const emptyMsg = panelEmptyMessage(panels, "tvl");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!protocols.length) {
    el.innerHTML = `<div class="empty-state">暂无协议数据</div>`;
    return;
  }

  el.innerHTML = protocols
    .map(
      item => `
      <a class="detail-row" href="${escapeHtml(item.sourceUrl || item.url)}" target="_blank" rel="noopener">
        <div>
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.category || "DeFi")} · ${escapeHtml((item.chains || []).join(", ") || item.chain || "-")}</span>
        </div>
        <div class="detail-right">
          <strong>${formatUsd(item.tvl)}</strong>
          ${renderDayChange(item.change1d)}
        </div>
      </a>
    `
    )
    .join("");
}

function formatChainLabel(name) {
  const raw = String(name || "").trim();
  if (!raw) return SOURCE_PENDING_TEXT;
  if (raw.length <= 4 && raw === raw.toUpperCase()) return raw;
  if (raw.length <= 3) return raw.toUpperCase();
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function renderDexFeed(topDexes, stablecoins, profiles, boosts, panels) {
  const el = document.querySelector("#dex-feed");
  const emptyMsg = panelEmptyMessage(panels, "inflow");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  const rows = [
    ...(topDexes || []).slice(0, 8).map(item => ({
      kind: "dex",
      title: `DEX · ${formatChainLabel(item.name)}`,
      value: `24h 成交额${formatUsd(item.volume24h)}`,
      change1d: item.change1d,
      sourceUrl: item.sourceUrl
    })),
    ...(stablecoins || []).slice(0, 6).map(item => ({
      kind: "stable",
      title: `Stablecoins · ${formatChainLabel(item.name)}`,
      value: `流通 ${formatUsd(item.circulatingUsd)}`,
      change1d: item.change1d,
      sourceUrl: item.sourceUrl
    }))
  ];

  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">暂无 DEX / 稳定币数据</div>`;
    return;
  }

  el.innerHTML = rows
    .map(
      row => `
      <a class="alert-row feed-row" href="${escapeHtml(row.sourceUrl || "#")}" target="_blank" rel="noopener">
        <span class="alert-dot ${row.kind === "stable" ? "gold" : "cyan"}"></span>
        <div class="feed-main">
          <strong>${escapeHtml(row.title)}</strong>
          <span>${escapeHtml(row.value)}</span>
        </div>
        ${renderDayChange(row.change1d)}
      </a>
    `
    )
    .join("");
}

function renderCoreFlowMonitor(anomalies, meta = {}) {
  const el = document.querySelector("#heat-board");
  if (!el) return;
  const rows = sortAnomaliesForDisplay(anomalies || []).filter(
    item => item.signalKind === "bridge" || item.metric === "Bridge Inflow"
  );
  if (!rows.length) {
    el.innerHTML = `
      <div class="empty-state">
        跨链桥持续监控中：按公链聚合主流跨链桥协议，24h 流入 / TVL 变化达到 30% 以上会标记为异动。
      </div>
    `;
    return;
  }
  el.innerHTML = rows.slice(0, 80).map((item, index) => `
    <a class="heat-row hot" href="${escapeHtml(item.sourceUrl || "#")}" target="_blank" rel="noopener">
      <span class="heat-rank">#${index + 1}</span>
      <div class="heat-main">
        <div class="heat-top">
          <strong>${escapeHtml(item.chainSymbol || item.chainName || "CHAIN")}</strong>
          <span>${escapeHtml(item.chainName || "")}</span>
        </div>
        <div class="heat-raw-grid">
          <span>类型 <b>跨链桥</b></span>
          <span>协议 <b>${escapeHtml(item.entityName || "未知协议")}</b></span>
          <span>24h变化 <b>${escapeHtml(anomalyCardSignalText(item))}</b></span>
          <span>桥TVL <b>${formatUsd(item.valueUsd)}</b></span>
        </div>
      </div>
    </a>
  `).join("");
}

function renderChainBoard(chains, panels, anomalyData = {}) {
  const el = document.querySelector("#heat-board");
  if (!el) return;
  if (currentView === "core" || document.body.dataset.view === "core") {
    renderCoreFlowMonitor(anomalyData.anomalies || [], anomalyData.meta || {});
    return;
  }
  const emptyMsg = panelEmptyMessage(panels, "radar");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  const rows = [...(chains || [])].slice(0, 20);
  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">暂无数据</div>`;
    return;
  }

  el.innerHTML = rows
    .map((chain, index) => `
        <a class="heat-row cool" href="${escapeHtml(chain.sourceUrl || "https://defillama.com/chains")}" target="_blank" rel="noopener">
          <span class="heat-rank">#${index + 1}</span>
          <div class="heat-main">
            <div class="heat-top">
              <strong>${escapeHtml(chain.symbol)}</strong>
              <span>${escapeHtml(chain.label || chain.type || "")}</span>
            </div>
            <div class="heat-raw-grid">
              <span>TVL <b>${formatUsd(chain.tvl)}</b></span>
              <span>DEX 24h <b>${formatUsd(chain.dexVolume24h)}</b></span>
              <span>Fees 24h <b>${formatUsd(chain.fees24h)}</b></span>
              <span>Stable <b>${formatUsd(chain.stablecoinUsd)}</b></span>
            </div>
          </div>
        </a>
    `)
    .join("");
}

function renderDexTopChains(items, targetId, panels) {
  const el = document.querySelector(targetId);
  if (!el) return;
  const emptyMsg = panelEmptyMessage(panels, "inflow");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!items.length) {
    el.innerHTML = `<div class="empty-state">暂无链级 DEX 24h 数据</div>`;
    return;
  }
  el.innerHTML = items
    .map(
      item => `
      <a class="detail-row" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener">
        <div>
          <strong>#${item.rank} ${escapeHtml(item.name)}</strong>
          <span>链级 24h 成交</span>
        </div>
        <div class="detail-right">
          <strong>${formatUsd(item.volume24h)}</strong>
          ${renderDayChange(item.change1d)}
        </div>
      </a>
    `
    )
    .join("");
}

function renderDexTopProtocols(items, targetId, panels) {
  const el = document.querySelector(targetId);
  if (!el) return;
  const emptyMsg = panelEmptyMessage(panels, "inflow");
  if (emptyMsg) {
    el.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }
  if (!items.length) {
    el.innerHTML = `<div class="empty-state">暂无协议?DEX 24h 数据</div>`;
    return;
  }
  el.innerHTML = items
    .map(
      item => `
      <a class="detail-row" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener">
        <div>
          <strong>#${item.rank} ${escapeHtml(item.name)}</strong>
          <span>协议 24h 成交</span>
        </div>
        <div class="detail-right">
          <strong>${formatUsd(item.volume24h)}</strong>
          ${renderDayChange(item.change1d)}
        </div>
      </a>
    `
    )
    .join("");
}

function updateDexFeedMeta(dexFeed, panels) {
  const totalEl = document.querySelector("#dex-total-24h");
  if (totalEl) {
    totalEl.textContent = panelReady(panels?.inflow) ? formatUsd(dexFeed?.total24h) : "数据源同步中";
  }
}

function panelReady(panel) {
  return Boolean(panel && panel.ready);
}

function isMobileLayout() {
  return Boolean(window.matchMedia?.("(max-width: 760px)")?.matches);
}

function syncLayoutMode() {
  document.body.classList.toggle("is-mobile-layout", isMobileLayout());
}

const MOBILE_HOME_VIEWS = new Set(["discover", "pools", "core"]);
const DESKTOP_HOME_VIEWS = new Set(["discover", "pools", "core"]);
const DESKTOP_RADAR_SLICE_VIEWS = new Set(["core"]);

const MOBILE_TAB_VIEWS = new Set(["radar", "watch", "membership", "meme", "account"]);

const MOBILE_RADAR_SLICE_VIEWS = new Set(["core"]);

function mobileBottomTabForView(view) {
  if (view === "watch") return "watch";
  if (view === "membership") return "membership";
  if (view === "meme") return "meme";
  if (view === "account") return "account";
  return "radar";
}

function syncMobileAuthWallet() {
  const walletBtn = document.querySelector("#mobile-h5-wallet");
  if (!walletBtn) return;
  const auth = authState();
  if (!auth?.isLoggedIn?.()) {
    walletBtn.textContent = "登录";
    walletBtn.title = "登录 / 注册";
    return;
  }
  const label = auth.getUserLabel?.() || "已登录";
  walletBtn.textContent = label;
  walletBtn.title = label;
}

function syncMobileShell(view) {
  if (!isMobileLayout()) return;

  const bottomTab = mobileBottomTabForView(view);
  document.querySelectorAll("#mobile-h5-bottom-nav .m-h5-tab").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.view === bottomTab);
  });

  document.querySelectorAll("#mobile-h5-subnav .m-h5-subnav-item").forEach(btn => {
    const subView = btn.dataset.view;
    const active = subView === "radar" ? view === "radar" : subView === view;
    btn.classList.toggle("active", active);
  });

  syncMobileAuthWallet();
}

function syncNavActive(view) {
  const onMobileHomeChild = isMobileLayout() && MOBILE_HOME_VIEWS.has(view);
  const onDesktopHomeChild = !isMobileLayout() && DESKTOP_HOME_VIEWS.has(view);

  document.querySelectorAll(".nav-top .nav-item").forEach(btn => {
    const navView = btn.dataset.view;
    if (navView === "radar") {
      btn.classList.toggle("active", view === "radar" || onMobileHomeChild || onDesktopHomeChild);
      return;
    }
    btn.classList.toggle("active", navView === view);
  });

  document.querySelectorAll(".mobile-home-shortcut").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.view === view);
  });
}

function syncMobileBackButton() {
  const btn = document.querySelector("#mobile-back-home");
  if (btn) btn.hidden = true;
}

function setView(view) {
  syncLayoutMode();
  view = normalizeView(view);
  window.dispatchEvent(new CustomEvent("chain-hide-membership"));
  currentView = view;
  document.body.dataset.view = view;
  syncNavActive(view);
  syncMobileMetricLinks();
  syncMobileBackButton(view);
  syncMobileShell(view);

  syncWatchMembershipUi();

  document.querySelectorAll(".view-panel").forEach(panel => {
    const name = panel.dataset.panel;
    if (view === "radar" && !isMobileLayout()) {
      panel.classList.toggle("hidden", name !== "radar");
    } else if (!isMobileLayout() && DESKTOP_RADAR_SLICE_VIEWS.has(view)) {
      panel.classList.toggle("hidden", name !== "radar");
    } else if (isMobileLayout() && MOBILE_RADAR_SLICE_VIEWS.has(view)) {
      panel.classList.toggle("hidden", name !== "radar");
    } else {
      panel.classList.toggle("hidden", name !== view);
    }
  });

  rerenderCurrentRadarSlice();

  document.querySelector(".dashboard-scroll")?.scrollTo({ top: 0, behavior: "smooth" });
  document.querySelector(".dashboard")?.scrollTo({ top: 0, behavior: "smooth" });
}

function rerenderCurrentRadarSlice() {
  if (!dashboardData) return;
  if (currentView === "core") {
    renderCoreFlowMonitor(dashboardData.anomalies || [], dashboardData.anomalyMeta || {});
    return;
  }
  if (currentView === "radar") {
    renderChainBoard(dashboardData.chains || [], dashboardData.panels || {}, {
      anomalies: dashboardData.anomalies || [],
      meta: dashboardData.anomalyMeta || {}
    });
  }
}

function syncFilterButtons() {
  document.querySelectorAll(".segmented button").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.filter === poolFilter);
  });
}

function formatSurgePctDisplay(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "--";
  if (Math.abs(n) > 500) return n >= 0 ? ">500%" : "<-500%";
  const sign = n >= 0 ? "+" : "-";
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 0 : 1;
  return `${sign}${abs.toFixed(digits)}%`;
}

function anomalyHeadlineText(item) {
  if (!item) return "";
  if (item.signalKind === "dual") {
    const chain = item.chainName || "";
    const symbol = item.tokenSymbol || item.entityName || "";
    return `${chain} · ${symbol} ${formatSurgePctDisplay(item.tokenChangePct)} · DEX ${formatSurgePctDisplay(item.dexChange1dPct)}`;
  }
  return `${item.chainName || ""} ${item.metric || ""} ${formatSurgePctDisplay(item.change1dPct)}`.trim();
}

function anomalyReasonText(item) {
  if (item?.signalKind === "dual") {
    const symbol = item.tokenSymbol || item.entityName || "代币";
    const chain = item.chainName || "";
    const tokenPct = formatSurgePctDisplay(item.tokenChangePct);
    const dexPct = formatSurgePctDisplay(item.dexChange1dPct);
    return chain
      ? `${chain} · ${symbol}：DEX 24h ${dexPct}，代币 ${tokenPct}`
      : `${symbol}：DEX 24h ${dexPct}，代币 ${tokenPct}`;
  }
  const pct = formatSurgePctDisplay(item?.change1dPct);
  const metric = item?.metric || "指标";
  const labels = {
    TVL: `TVL 24h ${pct}`,
    "DeFi TVL": `协议 TVL 24h ${pct}`,
    DEX: `DEX 成交 24h ${pct}`,
    Fees: `链上手续费 24h ${pct}`,
    "Early Alpha": `代币 / DEX 同涨 ${pct}`,
    "Bridge Inflow": `\u8de8\u94fe\u6d41\u5165 24h ${pct}`,
  };
  return labels[metric] || `${metric} 24h ${pct}`;
}

function coldTierLabel(tier) {
  if (tier === "cold") return "冷门";
  if (tier === "emerging") return "新兴";
  if (tier === "major") return "主流";
  return "全链";
}

function anomalyCardChainName(item) {
  return item?.chainName || item?.chainSymbol || "--";
}

function anomalyMetricBadge(item) {
  if (item?.signalKind === "dual") return "代币 / DEX";
  if (item?.signalKind === "bridge") return "\u8de8\u94fe\u6d41\u5165";
  return item?.metric || "信号";
}

function anomalyCardMeta(item) {
  const tier = coldTierLabel(item?.coldTier);
  if (item?.signalKind === "dual") {
    return `${tier} · ${item.tokenSymbol || item.entityName || "--"}`;
  }
  return `${tier} · ${item?.entityName || item?.chainSymbol || "--"}`;
}

function anomalyCardPctValue(item) {
  if (item?.signalKind === "dual") {
    const token = Number(item.tokenChangePct) || 0;
    const dex = Number(item.dexChange1dPct) || 0;
    return Math.abs(token) >= Math.abs(dex) ? token : dex;
  }
  return Number(item?.change1dPct) || 0;
}

function anomalyCardSignalText(item) {
  if (item?.signalKind === "bridge" && item.change1dPct == null) return "流入";
  return formatSurgePctDisplay(anomalyCardPctValue(item));
}

function anomalyCardPctClass(item, severe) {
  const pct = anomalyCardPctValue(item);
  if (severe || pct >= 50) return "is-severe";
  if (pct > 0) return "is-up";
  if (pct < 0) return "is-down";
  return "is-flat";
}

function anomalyCardMetaClass(item) {
  if (item?.coldTier === "cold") return "meta-cold";
  if (item?.coldTier === "emerging") return "meta-emerging";
  if (item?.signalKind === "dual") return "meta-dual";
  return "";
}

function renderAnomalyCard(item) {
  const dual = item.signalKind === "dual";
  const severe =
    dual || item.severity === "extreme" || item.severity === "high" || Math.abs(anomalyCardPctValue(item)) >= 50;
  const pctClass = anomalyCardPctClass(item, severe);
  const metaClass = anomalyCardMetaClass(item);
  return `
      <a class="anomaly-card detail-row ${severe ? "severe" : ""} ${dual ? "dual" : ""}" href="${escapeHtml(item.sourceUrl || "#")}" target="_blank" rel="noopener">
        <div class="anomaly-card-row anomaly-card-row-top">
          <span class="anomaly-card-chain">${escapeHtml(anomalyCardChainName(item))}</span>
          <span class="anomaly-metric-pill">${escapeHtml(anomalyMetricBadge(item))}</span>
          <span class="anomaly-card-pct ${pctClass}">${escapeHtml(anomalyCardSignalText(item))}</span>
        </div>
        <div class="anomaly-card-row anomaly-card-row-bottom">
          <span class="anomaly-card-meta ${metaClass}">${escapeHtml(anomalyCardMeta(item))}</span>
          <span class="anomaly-card-value">${formatUsd(item.valueUsd)}</span>
        </div>
      </a>
    `;
}

function anomalyColdTierRank(tier) {
  if (tier === "cold") return 3;
  if (tier === "emerging") return 2;
  if (tier === "major") return 0;
  return 1;
}

function sortAnomaliesForDisplay(rows = []) {
  return [...rows].sort((a, b) => {
    const tierDiff = anomalyColdTierRank(b.coldTier) - anomalyColdTierRank(a.coldTier);
    if (tierDiff !== 0) return tierDiff;
    const dualDiff = (b.signalKind === "dual" ? 1 : 0) - (a.signalKind === "dual" ? 1 : 0);
    if (dualDiff !== 0) return dualDiff;
    const aPct =
      a.signalKind === "dual"
        ? Math.max(Math.abs(Number(a.tokenChangePct) || 0), Math.abs(Number(a.dexChange1dPct) || 0))
        : Math.abs(Number(a.change1dPct) || 0);
    const bPct =
      b.signalKind === "dual"
        ? Math.max(Math.abs(Number(b.tokenChangePct) || 0), Math.abs(Number(b.dexChange1dPct) || 0))
        : Math.abs(Number(b.change1dPct) || 0);
    return bPct - aPct;
  });
}

function renderAnomalyBoard(anomalies, panels, meta = {}) {
  const boards = [
    {
      el: document.querySelector("#anomaly-board"),
      countEl: document.querySelector("#anomaly-board-count"),
      subtitleEl: document.querySelector("#anomaly-board-subtitle")
    },
    {
      el: document.querySelector("#mobile-anomaly-board"),
      countEl: document.querySelector("#mobile-anomaly-board-count"),
      subtitleEl: document.querySelector("#mobile-anomaly-board-subtitle")
    }
  ];

  const emptyMsg = panelEmptyMessage(panels, "anomaly");
  const rows = sortAnomaliesForDisplay(anomalies || []);
  const subtitle = emptyMsg
    ? emptyMsg
    : `已扫 ${meta.scannedChains || "全网"} 条公链 · ${meta.dualCount ?? rows.filter(item => item.signalKind === "dual").length} 条代币 / DEX / 跨链桥流入异动`;
  const html = emptyMsg
    ? `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`
    : !rows.length
      ? `<div class="empty-state">暂无代币 / DEX / 跨链桥流入同步放量的链，扫描继续中</div>`
      : rows.map(item => renderAnomalyCard(item)).join("");

  const hasAlerts = !emptyMsg && rows.length > 0;
  toggleAlertHighlight(".anomaly-panel", hasAlerts);

  boards.forEach(board => {
    if (!board.el) return;
    if (board.countEl) board.countEl.textContent = String(emptyMsg ? 0 : rows.length);
    if (board.subtitleEl) board.subtitleEl.textContent = subtitle;
    board.el.innerHTML = html;
  });
}

function anomalyViewForLayout() {
  return isMobileLayout() ? "membership" : "anomaly";
}

function normalizeView(view) {
  if (view === "membership" && !isMobileLayout()) return "anomaly";
  if (view === "anomaly" && isMobileLayout()) return "membership";
  if (view === "meme" && !isMobileLayout()) return "radar";
  return view;
}

function renderAnomalyMetric(anomalies, metrics, panels) {
  const card = document.querySelector("#anomaly-metric-card");
  const countEl = document.querySelector("#metric-anomaly-count");
  const tickerEl = document.querySelector("#metric-anomaly-ticker");
  if (!countEl || !tickerEl) return;

  const emptyMsg = panelEmptyMessage(panels, "anomaly");
  const rows = sortAnomaliesForDisplay(anomalies || []);
  const activeCount = emptyMsg ? 0 : rows.length;

  countEl.textContent = String(activeCount);

  const applyTicker = (text, alarm) => {
    tickerEl.textContent = text;
    card?.classList.toggle("alarm", alarm);
  };

  if (emptyMsg) {
    applyTicker(emptyMsg, false);
    renderMobileMonitorEventCarousel();
    return;
  }

  if (activeCount > 0) {
    const headline = anomalyHeadlineText(rows[0]) || metrics.topAnomalyHeadline || "";
    applyTicker(headline, true);
  } else {
    applyTicker("扫描中 · 等待代币 / DEX 同涨", false);
  }

  renderMobileMonitorEventCarousel();
}

function renderDashboard(data) {
  const chains = data.chains || [];
  const chainDexInflow = data.chainDexInflow || [];
  const newChains = data.newChains || [];
  const metrics = data.metrics || {};
  const panels = data.panels || {};
  const dexFeed = data.dexFeed || { topChains: [], topProtocols: [], total24h: 0 };

  document.querySelector("#metric-hot-chain").textContent = metrics.topTvlChain || (chains[0] ? chains[0].symbol : SOURCE_PENDING_TEXT);
  document.querySelector("#metric-bridge").textContent = formatUsd(metrics.topTvlUsd ?? chains[0]?.tvl);
  renderAnomalyMetric(data.anomalies || [], metrics, panels);
  renderAnomalyBoard(
    data.anomalies || [],
    panels,
    data.anomalyMeta || {}
  );
  document.querySelector("#metric-newnets").textContent = metrics.newMainnets ?? newChains.length;
  document.querySelector("#clock").textContent = data.generatedAt
    ? new Date(data.generatedAt).toLocaleTimeString("zh-CN", { hour12: false })
    : "数据源同步中";

  syncWatchPickerOptions();
  renderWatchSelectedChips();
  if (memeMonitorData) renderMemeMonitor(memeMonitorData);
  renderNewChains(newChains, panels);
  renderChainDexInflow(chainDexInflow, "#pool-table", panels);
  renderChainDexInflow(chainDexInflow, "#pool-table-home", panels);
  if (chainWatchData) renderChainWatch(chainWatchData);
  renderDiscover(newChains, panels);
  renderUpcomingMainnets(data.upcomingMainnets || [], panels);
  renderTvl(data.tvlRanking || [], panels);
  renderProtocols(data.protocols || [], panels);
  renderDexFeed(data.topDexes || [], data.stablecoins || [], data.dexProfiles || [], data.dexBoosts || [], panels);
  renderChainBoard(chains, panels, { anomalies: data.anomalies || [], meta: data.anomalyMeta || {} });
  renderDexTopChains(dexFeed.topChains || [], "#dex-top-chains", panels);
  renderDexTopProtocols(dexFeed.topProtocols || [], "#dex-top-protocols", panels);
  updateDexFeedMeta(dexFeed, panels);
  renderMobileMonitorEventCarousel();
  setView(currentView);
  syncFilterButtons();
}

async function loadUpcoming() {
  if (!running) return;
  try {
    const response = await fetch("/api/upcoming", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) return;
    if (dashboardData) {
      dashboardData.upcomingMainnets = data.upcomingMainnets || [];
      dashboardData.upcomingMeta = data.upcomingMeta || dashboardData.upcomingMeta;
      dashboardData.panels = { ...dashboardData.panels, upcoming: data.panels?.upcoming };
    }
    if (memeMonitorData) renderMemeMonitor(memeMonitorData);
    renderUpcomingMainnets(data.upcomingMainnets || [], data.panels || dashboardData?.panels || {});
  } catch {
    // keep previous sidebar state
  }
}

async function loadMemeMonitor(options = {}) {
  if (!running) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.force ? 180_000 : 20_000);
    const response = await fetch(options.force ? "/api/meme-monitor?force=1" : "/api/meme-monitor", {
      cache: "no-store",
      signal: controller.signal
    });
    clearTimeout(timer);
    const data = await response.json();
    if (!response.ok) return;
    memeMonitorData = data;
    renderMemeMonitor(data);
  } catch {
    if (memeMonitorData) renderMemeMonitor(memeMonitorData);
  }
}

async function loadAnomalies() {
  if (!running) return;
  try {
    const response = await fetch("/api/anomalies", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) return;
    if (dashboardData) {
      dashboardData.anomalies = data.anomalies || [];
      dashboardData.anomalyPushFeed = data.anomalyPushFeed || [];
      dashboardData.anomalyMeta = data.anomalyMeta || dashboardData.anomalyMeta;
      dashboardData.panels = { ...dashboardData.panels, anomaly: data.panels?.anomaly };
      dashboardData.metrics = {
        ...dashboardData.metrics,
        anomalyCount: data.anomalyMeta?.count ?? (data.anomalies || []).length,
        topAnomalyHeadline: data.anomalies?.[0]?.headline || null,
        topAnomalyChange: data.anomalies?.[0]?.change1dPct ?? null
      };
      renderAnomalyMetric(dashboardData.anomalies, dashboardData.metrics, dashboardData.panels);
      renderAnomalyBoard(
        dashboardData.anomalies,
        dashboardData.panels,
        dashboardData.anomalyMeta || {}
      );
      rerenderCurrentRadarSlice();
    } else {
      renderAnomalyMetric(data.anomalies || [], data.anomalyMeta || {}, data.panels || {});
      renderAnomalyBoard(
        data.anomalies || [],
        data.panels || {},
        data.anomalyMeta || {}
      );
    }
  } catch {
    // keep previous anomaly state
  }
}

async function loadDashboard(options = {}) {
  if (!running) return;
  const force = Boolean(options.force);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    const response = await fetch(force ? "/api/dashboard?force=1" : "/api/dashboard", {
      cache: "no-store",
      signal: controller.signal
    });
    clearTimeout(timer);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (!(data.chains && data.chains.length) && dashboardData) {
      return;
    }
    dashboardData = data;
    renderDashboard(data);
  } catch (error) {
    if (dashboardData) {
      return;
    }
    renderPushFeed([], "#watch-preview-feed", "暂无数据");
  }
}


function initChainWatchControls() {
  document.querySelector("#watch-login-btn")?.addEventListener("click", () => {
    authState()?.showLoginModal?.();
  });
  document.querySelector("#watch-upgrade-btn")?.addEventListener("click", () => {
    authState()?.showMembershipModal?.();
  });
  document.querySelector("#watch-member-upgrade-btn")?.addEventListener("click", () => {
    authState()?.showMembershipModal?.();
  });

  ["#watch-tg-token", "#watch-tg-chat", "#watch-wx-webhook"].forEach(selector => {
    document.querySelector(selector)?.addEventListener("change", savePushConfig);
    document.querySelector(selector)?.addEventListener("blur", savePushConfig);
  });

  document.querySelector("#watch-push-now-btn")?.addEventListener("click", () => {
    triggerWatchPushNow();
  });

  document.querySelector("#watch-add-btn")?.addEventListener("click", () => {
    if (!isWatchLoggedIn()) {
      authState()?.showLoginModal?.();
      return;
    }
    if (!authState()?.isMember?.()) {
      authState()?.showMembershipModal?.();
      return;
    }
    const picker = document.querySelector("#watch-chain-picker");
    const symbol = picker?.value;
    if (!symbol) return;
    const limit = watchLimit();
    if (!limit) return;
    const selections = chainWatchConfig.selections || [];
    if (selections.length >= limit) return;
    if (selections.some(item => watchSelectionKey(item) === watchSelectionKey({ symbol }))) return;
    const label = picker.selectedOptions[0]?.textContent?.split("路")[1]?.trim() || symbol;
    chainWatchConfig.selections = [...selections, { symbol, name: label }];
    saveChainWatchConfig();
    syncWatchPickerOptions();
    renderWatchSelectedChips();
    loadChainWatch();
  });

  document.querySelector("#watch-custom-toggle")?.addEventListener("click", showWatchCustomModal);
  document.querySelector("#watch-custom-close")?.addEventListener("click", hideWatchCustomModal);
  document.querySelector("#watch-custom-cancel")?.addEventListener("click", hideWatchCustomModal);
  document.querySelector("#watch-custom-add-btn")?.addEventListener("click", submitWatchCustomChain);
  document.querySelector("#watch-custom-modal")?.addEventListener("click", event => {
    if (event.target?.id === "watch-custom-modal") hideWatchCustomModal();
  });
  ["#watch-custom-chainid", "#watch-custom-name"].forEach(selector => {
    document.querySelector(selector)?.addEventListener("input", scheduleWatchCustomPreview);
    document.querySelector(selector)?.addEventListener("change", scheduleWatchCustomPreview);
  });
  ["#watch-custom-symbol", "#watch-custom-rpc", "#watch-custom-explorer", "#watch-custom-website"].forEach(
    selector => {
      document.querySelector(selector)?.addEventListener("change", scheduleWatchCustomPreview);
    }
  );

  document.querySelector("#watch-upcoming-all")?.addEventListener("change", event => {
    if (!isWatchLoggedIn() || !isMemberUser()) {
      event.target.checked = Boolean(chainWatchConfig.watchUpcomingMainnets);
      requireMemberAction(() => {});
      return;
    }
    chainWatchConfig.watchUpcomingMainnets = Boolean(event.target.checked);
    saveChainWatchConfig();
    syncUpcomingWatchControls();
    loadChainWatch();
  });

  document.querySelector("#watch-pro-add-token-btn")?.addEventListener("click", () => {
    requireMemberAction(async () => {
      if (!isProUser()) {
        window.dispatchEvent(new CustomEvent("chain-show-membership"));
        return;
      }
      const chain = document.querySelector("#watch-pro-token-chain")?.value?.trim();
      const address = document.querySelector("#watch-pro-token-address")?.value?.trim();
      const symbol = document.querySelector("#watch-pro-token-symbol")?.value?.trim();
      const status = document.querySelector("#watch-pro-token-status");
      try {
        await proWatchAction({ action: "add-token", chain, address, symbol });
        if (status) status.textContent = "已添加代币监控";
        document.querySelector("#watch-pro-token-address").value = "";
        document.querySelector("#watch-pro-token-symbol").value = "";
      } catch (error) {
        if (status) status.textContent = error.message || "添加失败";
      }
    });
  });

  document.querySelector("#watch-pro-add-wallet-btn")?.addEventListener("click", () => {
    requireMemberAction(async () => {
      if (!isProUser()) {
        window.dispatchEvent(new CustomEvent("chain-show-membership"));
        return;
      }
      const chain = document.querySelector("#watch-pro-wallet-chain")?.value?.trim();
      const address = document.querySelector("#watch-pro-wallet-address")?.value?.trim();
      const label = document.querySelector("#watch-pro-wallet-label")?.value?.trim();
      const status = document.querySelector("#watch-pro-wallet-status");
      try {
        await proWatchAction({ action: "add-wallet", chain, address, label });
        if (status) status.textContent = "已添加钱包监控";
        document.querySelector("#watch-pro-wallet-address").value = "";
        document.querySelector("#watch-pro-wallet-label").value = "";
      } catch (error) {
        if (status) status.textContent = error.message || "添加失败";
      }
    });
  });
}

initChainWatchControls();

document.querySelector("#anomaly-metric-card")?.addEventListener("click", () => setView(anomalyViewForLayout()));
document.querySelector("#mobile-watch-event-card")?.addEventListener("click", () => setView(anomalyViewForLayout()));

document.querySelectorAll("#mobile-h5-bottom-nav .m-h5-tab[data-view]").forEach(btn => {
  btn.addEventListener("click", () => setView(btn.dataset.view));
});

document.querySelectorAll("#mobile-h5-subnav .m-h5-subnav-item[data-view]").forEach(btn => {
  btn.addEventListener("click", () => setView(btn.dataset.view));
});

document.querySelector("#mobile-h5-boost")?.addEventListener("click", () => {
  document.querySelector("#boost-btn")?.click();
});

document.querySelector("#mobile-h5-wallet")?.addEventListener("click", () => {
  document.querySelector("#auth-btn")?.click();
});

document.querySelectorAll(".mobile-metric-link[data-view]").forEach(el => {
  const open = () => {
    const target = el.dataset.view;
    if (!target) return;
    if (!isMobileLayout() && !DESKTOP_HOME_VIEWS.has(target)) return;
    setView(target);
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  });
});

function syncMobileMetricLinks() {
  document.querySelectorAll(".mobile-metric-link[data-view]").forEach(el => {
    const target = el.dataset.view;
    const interactive = isMobileLayout() || DESKTOP_HOME_VIEWS.has(target);
    el.tabIndex = interactive ? 0 : -1;
    el.setAttribute("role", interactive ? "button" : "presentation");
  });
}

document.querySelector("#mobile-back-home")?.addEventListener("click", () => setView("radar"));

document.querySelector("#mobile-account-login")?.addEventListener("click", () => {
  showWalletLoginWarning();
});

document.querySelector("#wallet-login-warning-cancel")?.addEventListener("click", hideWalletLoginWarning);
document.querySelector("#wallet-login-warning-confirm")?.addEventListener("click", proceedWalletLogin);

document.querySelector("#mobile-account-manage")?.addEventListener("click", () => {
  authState()?.showAccountMenu?.();
});

document.querySelector("#mobile-account-membership")?.addEventListener("click", () => {
  window.dispatchEvent(new CustomEvent("chain-show-membership"));
});

document.querySelector("#mobile-account-watch")?.addEventListener("click", () => {
  setView("watch");
});

document.querySelector("#mobile-account-push")?.addEventListener("click", () => {
  openWatchPushSection();
});

window.addEventListener("chain-open-watch-push", () => {
  openWatchPushSection();
});

document.querySelector("#boost-btn").addEventListener("click", () => {
  loadDashboard({ force: true });
  loadMemeMonitor({ force: true });
});

document.querySelector("#copy-modal-cancel")?.addEventListener("click", () => {
  pendingContractCopy = null;
  hideContractCopyWarning();
});

document.querySelector("#copy-modal-confirm")?.addEventListener("click", () => {
  copyPendingContract().catch(() => hideContractCopyWarning());
});

document.querySelectorAll(".nav-item").forEach(btn => {
  btn.addEventListener("click", () => setView(btn.dataset.view));
});

document.querySelectorAll(".segmented button").forEach(btn => {
  btn.addEventListener("click", () => {
    poolFilter = btn.dataset.filter;
    syncFilterButtons();
    if (dashboardData) {
      renderChainDexInflow(dashboardData.chainDexInflow || [], "#pool-table", dashboardData.panels || {});
      renderChainDexInflow(dashboardData.chainDexInflow || [], "#pool-table-home", dashboardData.panels || {});
    }
  });
});

window.addEventListener("resize", () => setView(currentView));

syncLayoutMode();
syncMobileMetricLinks();
syncMobileBackButton(currentView);
syncMobileShell(currentView);

try {
  const bootUrl = new URL(window.location.href);
  if (bootUrl.searchParams.has("v")) {
    bootUrl.searchParams.delete("v");
    window.history.replaceState({}, "", `${bootUrl.pathname}${bootUrl.search}${bootUrl.hash}`);
  }
} catch {
  // ignore malformed location
}

loadDashboard();
loadAnomalies();
loadUpcoming();
loadChainWatch();
loadMemeMonitor();
syncWatchMembershipUi();
syncUpcomingWatchControls();
renderProWatchLists();

window.addEventListener("chain-auth-ready", () => {
  syncWatchMembershipUi();
  syncUpcomingWatchControls();
  syncMobileAuthWallet();
  syncWatchConfigFromServer().then(() => {
    syncWatchMembershipUi();
    loadChainWatch();
  });
});

window.addEventListener("chain-auth-change", () => {
  const limit = watchLimit();
  chainWatchConfig.selections = (chainWatchConfig.selections || []).slice(0, limit);
  if (!isMemberUser()) {
    chainWatchConfig.watchUpcomingMainnets = false;
    chainWatchConfig.upcomingSubscriptions = [];
  }
  saveChainWatchConfig();
  syncWatchConfigFromServer().then(() => {
    syncWatchMembershipUi();
    syncUpcomingWatchControls();
    syncMobileAuthWallet();
    renderWatchSelectedChips();
    syncWatchPickerOptions();
    if (isWatchLoggedIn() && isMemberUser()) loadChainWatch();
  });
});

setInterval(loadAnomalies, LIGHT_REFRESH_MS);
setInterval(loadDashboard, LIGHT_REFRESH_MS);
setInterval(loadUpcoming, YIELDS_REFRESH_MS);
setInterval(loadChainWatch, HEAVY_REFRESH_MS);
setInterval(loadMemeMonitor, MEME_REFRESH_MS);




