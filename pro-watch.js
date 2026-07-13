const watchStore = require("./watch-store");

const PRO_CHANGE_THRESHOLD = 12;
const PRO_WALLET_POLL_LIMIT = 8;

const BLOCKSCOUT_BASE = {
  ethereum: "https://eth.blockscout.com",
  polygon: "https://polygon.blockscout.com",
  arbitrum: "https://arbitrum.blockscout.com",
  base: "https://base.blockscout.com",
  optimism: "https://optimism.blockscout.com",
  gnosis: "https://gnosis.blockscout.com"
};

const SOLANA_RPC = "https://api.mainnet-beta.solana.com";

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeChain(chain) {
  return String(chain || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

function formatPct(value) {
  const n = num(value);
  if (n == null) return "—";
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}%`;
}

function formatUsd(value) {
  const n = num(value);
  if (n == null) return "—";
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

async function fetchJson(url, { timeoutMs = 15_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDexTokenPairs(address) {
  const url = `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(address)}`;
  const json = await fetchJson(url, { timeoutMs: 20_000 });
  const pairs = Array.isArray(json?.pairs) ? json.pairs : [];
  pairs.sort((a, b) => num(b?.volume?.h24) - num(a?.volume?.h24));
  return pairs[0] || null;
}

function buildTokenPushItem(watch, pair, prev) {
  const price = num(pair?.priceUsd);
  const volume24h = num(pair?.volume?.h24);
  const change24h = num(pair?.priceChange?.h24);
  const symbol = watch.symbol || pair?.baseToken?.symbol || "TOKEN";
  const chain = watch.chain || pair?.chainId || "unknown";
  const id = watch.id || `${chain}:${watch.address}`;

  const snapshot = { price, volume24h, change24h, at: new Date().toISOString() };
  const pushItems = [];

  if (prev?.price != null && price != null && prev.price > 0) {
    const pct = ((price - prev.price) / prev.price) * 100;
    if (Math.abs(pct) >= PRO_CHANGE_THRESHOLD) {
      pushItems.push({
        kind: "pro-token",
        title: `${symbol} 价格 ${formatPct(pct)}`,
        detail: `${chain} · ${formatUsd(price)} · 24h ${formatPct(change24h)} · 成交 ${formatUsd(volume24h)}`,
        sourceUrl: pair?.url || `https://dexscreener.com/${chain}/${watch.address}`,
        chain,
        chainName: chain,
        at: snapshot.at
      });
    }
  } else if (change24h != null && Math.abs(change24h) >= PRO_CHANGE_THRESHOLD) {
    pushItems.push({
      kind: "pro-token",
      title: `${symbol} 24h ${formatPct(change24h)}`,
      detail: `${chain} · ${formatUsd(price)} · 成交 ${formatUsd(volume24h)}`,
      sourceUrl: pair?.url || `https://dexscreener.com/${chain}/${watch.address}`,
      chain,
      chainName: chain,
      at: snapshot.at
    });
  }

  return { pushItems, snapshot: { [id]: snapshot } };
}

async function scanTokenWatch(watch, proSnapshots = {}) {
  const address = String(watch?.address || "").trim();
  if (!address) return { pushItems: [], proSnapshots: {} };
  try {
    const pair = await fetchDexTokenPairs(address);
    if (!pair) return { pushItems: [], proSnapshots: {} };
    const id = watch.id || `${watch.chain}:${address}`;
    const prev = proSnapshots[id] || null;
    return buildTokenPushItem(watch, pair, prev);
  } catch {
    return { pushItems: [], proSnapshots: {} };
  }
}

async function fetchSolanaWalletActivity(address) {
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "getSignaturesForAddress",
    params: [address, { limit: PRO_WALLET_POLL_LIMIT }]
  };
  const response = await fetch(SOLANA_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const json = await response.json();
  return Array.isArray(json?.result) ? json.result : [];
}

async function fetchEvmWalletActivity(chain, address) {
  const base = BLOCKSCOUT_BASE[normalizeChain(chain)];
  if (!base) return [];
  const url = `${base}/api/v2/addresses/${encodeURIComponent(address)}/transactions?filter=to%20%7C%20from`;
  const json = await fetchJson(url, { timeoutMs: 20_000 });
  return Array.isArray(json?.items) ? json.items : [];
}

async function scanWalletWatch(watch, proSnapshots = {}) {
  const address = String(watch?.address || "").trim();
  const chain = normalizeChain(watch?.chain);
  if (!address) return { pushItems: [], proSnapshots: {} };

  const id = watch.id || `${chain}:${address}`;
  const prev = proSnapshots[id] || null;
  const pushItems = [];
  const at = new Date().toISOString();

  try {
    let latestKey = null;
    let detail = "";

    if (chain === "solana") {
      const txs = await fetchSolanaWalletActivity(address);
      latestKey = txs[0]?.signature || null;
      detail = latestKey ? `最新签名 ${latestKey.slice(0, 8)}…` : "暂无新交易";
    } else if (BLOCKSCOUT_BASE[chain]) {
      const txs = await fetchEvmWalletActivity(chain, address);
      const tx = txs[0];
      latestKey = tx?.hash || null;
      const method = tx?.method || tx?.tx_types?.[0] || "transfer";
      detail = latestKey ? `${method} · ${latestKey.slice(0, 10)}…` : "暂无新交易";
    } else {
      return { pushItems: [], proSnapshots: {} };
    }

    const snapshot = { latestKey, at };
    if (latestKey && latestKey !== prev?.latestKey) {
      const label = watch.label || `${address.slice(0, 6)}…${address.slice(-4)}`;
      pushItems.push({
        kind: "pro-wallet",
        title: `钱包 ${label} 有新动态`,
        detail: `${chain} · ${detail}`,
        sourceUrl: watch.explorerUrl || null,
        chain,
        chainName: chain,
        at
      });
    }

    return { pushItems, snapshot: { [id]: snapshot } };
  } catch {
    return { pushItems: [], proSnapshots: {} };
  }
}

async function scanProWatches({ tokens = [], wallets = [] } = {}, proSnapshots = {}) {
  const pushItems = [];
  const nextSnapshots = {};

  for (const token of tokens.slice(0, 50)) {
    const result = await scanTokenWatch(token, proSnapshots);
    pushItems.push(...result.pushItems);
    Object.assign(nextSnapshots, result.proSnapshots);
    await new Promise(resolve => setTimeout(resolve, 350));
  }

  for (const wallet of wallets.slice(0, 20)) {
    const result = await scanWalletWatch(wallet, proSnapshots);
    pushItems.push(...result.pushItems);
    Object.assign(nextSnapshots, result.proSnapshots);
    await new Promise(resolve => setTimeout(resolve, 400));
  }

  return { pushItems, proSnapshots: nextSnapshots };
}

function validateProTokenInput({ chain, address, symbol, label }) {
  const addr = String(address || "").trim();
  if (!addr || addr.length < 8) throw new Error("代币合约地址无效");
  return {
    id: watchStore.newProId(),
    chain: String(chain || "unknown").trim(),
    address: addr,
    symbol: String(symbol || "").trim() || addr.slice(0, 6),
    label: String(label || "").trim() || null,
    addedAt: new Date().toISOString()
  };
}

function validateProWalletInput({ chain, address, label, explorerUrl }) {
  const addr = String(address || "").trim();
  const normalizedChain = normalizeChain(chain);
  if (!addr || addr.length < 8) throw new Error("钱包地址无效");
  if (normalizedChain !== "solana" && !BLOCKSCOUT_BASE[normalizedChain]) {
    throw new Error("该链钱包监控暂支持 Solana 与 Ethereum/Polygon/Arbitrum/Base/Optimism/Gnosis");
  }
  return {
    id: watchStore.newProId(),
    chain: normalizedChain,
    address: addr,
    label: String(label || "").trim() || `${addr.slice(0, 6)}…${addr.slice(-4)}`,
    explorerUrl: explorerUrl || null,
    addedAt: new Date().toISOString()
  };
}

module.exports = {
  PRO_CHANGE_THRESHOLD,
  scanProWatches,
  scanTokenWatch,
  scanWalletWatch,
  validateProTokenInput,
  validateProWalletInput,
  BLOCKSCOUT_BASE
};
