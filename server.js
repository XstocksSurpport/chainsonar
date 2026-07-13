const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const crossVerify = require("./cross-verify");
const chainWatch = require("./chain-watch");
const membership = require("./membership");
const watchStore = require("./watch-store");
const pushDispatcher = require("./push-dispatcher");
const proWatch = require("./pro-watch");
const jsonStore = require("./json-blob-store");
const flowMonitor = require("./flow-monitor");
const { resolveChainIntro } = require("./chain-intros");
const { projectRoot, dataFile, isVercel } = require("./storage-path");

const port = Number(process.env.PORT || 3001);
const root = projectRoot;
const statePath = dataFile("chain-state.json");
const cachePath = dataFile("dashboard-cache.json");
const PUSH_CYCLE_MS = Number(process.env.PUSH_CYCLE_MS || 3 * 60_000);
const AUTO_PUSH_ON_UPDATE = process.env.AUTO_PUSH_ON_UPDATE !== "false";
let pushOnUpdateTimer = null;
let pushCycleRunning = false;

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml"
};

const DATA_SOURCES = {
  ...Object.fromEntries(
    Object.values(crossVerify.SOURCE_CATALOG).map(item => [
      item.id,
      {
        id: item.id,
        name: item.name,
        url: item.url,
        api: item.api,
        fields: item.name
      }
    ])
  )
};

const CORE_CHAINS = [
  { symbol: "ETH", label: "Ethereum", aliases: ["Ethereum"], type: "L1", stack: "EVM" },
  { symbol: "Base", label: "Base", aliases: ["Base"], type: "L2", stack: "EVM" },
  { symbol: "SOL", label: "Solana", aliases: ["Solana"], type: "L1", stack: "SVM" },
  { symbol: "BNB", label: "BNB Chain", aliases: ["BSC", "Binance", "BNB Chain", "bsc"], type: "L1", stack: "EVM" },
  { symbol: "TON", label: "TON", aliases: ["TON", "The Open Network"], type: "L1", stack: "TVM" },
  { symbol: "TRC20", label: "Tron", aliases: ["Tron"], type: "L1", stack: "TVM" },
  { symbol: "ARB", label: "Arbitrum", aliases: ["Arbitrum"], type: "L2", stack: "EVM" },
  { symbol: "HyperEVM", label: "Hyperliquid", aliases: ["Hyperliquid L1", "HyperEVM", "Hyperliquid"], type: "EVM", stack: "EVM" },
  { symbol: "SUI", label: "Sui", aliases: ["Sui"], type: "L1", stack: "Move" },
  { symbol: "Robinhood", label: "Robinhood Chain", aliases: ["Robinhood Chain", "Robinhood", "robinhood"], type: "RWA", stack: "EVM" },
  { symbol: "XLayer", label: "X Layer", aliases: ["X Layer", "XLayer", "xlayer"], type: "L2", stack: "EVM" },
  { symbol: "AVAX", label: "Avalanche", aliases: ["Avalanche", "avax", "Avax"], type: "L1", stack: "EVM" },
  { symbol: "BTC", label: "Bitcoin", aliases: ["Bitcoin"], type: "L1", stack: "UTXO" },
  { symbol: "OP", label: "Optimism", aliases: ["OP Mainnet", "Optimism", "op"], type: "L2", stack: "EVM" },
  { symbol: "zkSync", label: "ZKsync Era", aliases: ["ZKsync Era", "zkSync Era", "zksync", "era"], type: "L2", stack: "EVM" },
  { symbol: "Polygon", label: "Polygon", aliases: ["Polygon", "Polygon PoS"], type: "L2", stack: "EVM" },
  { symbol: "Dogechain", label: "Dogechain", aliases: ["Dogechain"], type: "Meme", stack: "EVM" },
  { symbol: "Shibchain", label: "Shibarium", aliases: ["Shibarium", "Shibchain"], type: "Meme", stack: "EVM" },
  { symbol: "APT", label: "Aptos", aliases: ["Aptos"], type: "L1", stack: "Move" },
  { symbol: "Linea", label: "Linea", aliases: ["Linea"], type: "L2", stack: "EVM" }
];

function normalizeNameStatic(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Mature chains that must never appear as "鏂颁富缃?. */
const ESTABLISHED_CHAINS = new Set(
  [
    "Ethereum", "Bitcoin", "BSC", "Binance", "BNB Chain", "Solana", "Tron", "Avalanche", "Polygon",
    "Arbitrum", "Optimism", "OP Mainnet", "Base", "Fantom", "Near", "NEAR", "Starknet", "Aptos", "Sui",
    "Cosmos", "Cardano", "Polkadot", "TON", "Cronos", "Gnosis", "Celo", "Moonbeam", "Moonriver",
    "ZKsync Era", "zkSync Era", "Linea", "Scroll", "Blast", "Mantle", "opBNB", "Polygon zkEVM",
    "Manta", "Mode", "Metis", "Boba", "Kava", "Aurora", "Harmony", "HECO", "OKTChain", "Waves",
    "Algorand", "Tezos", "EOS", "Flow", "Hedera", "ICP", "Filecoin", "Injective", "Sei", "Celestia",
    "dYdX", "Osmosis", "Kaia", "Klaytn", "Ronin", "Immutable zkEVM", "Core", "Rootstock", "Litecoin",
    "Dogecoin", "PulseChain", "Fuse", "Telos", "Evmos", "Canto", "ZetaChain", "Taiko", "Fraxtal",
    "World Chain", "Berachain", "Abstract", "Soneium", "Ink", "Hyperliquid", "Hyperliquid L1",
    "Dogechain", "Shibarium", "X Layer", "Astar", "KCC", "ThunderCore", "Wanchain",
    "Ontology", "Elrond", "MultiversX", "Stacks", "Bitcoin Cash", "Kaspa"
  ].map(normalizeNameStatic)
);

const NEW_MAINNET_MAX_AGE_DAYS = 90;
const LIGHT_REFRESH_MS = 60_000;
const HEAVY_REFRESH_MS = 10 * 60_000;
const YIELDS_REFRESH_MS = 15 * 60_000;
const MEME_MONITOR_TTL_MS = LIGHT_REFRESH_MS;
const MEME_MAJOR_GECKO_NETWORKS = new Set([
  "eth",
  "solana",
  "bsc",
  "arbitrum",
  "base",
  "polygon_pos",
  "avax",
  "optimism",
  "tron",
  "ton"
]);
const MEME_MAJOR_DEX_CHAINS = new Set([
  "ethereum",
  "eth",
  "solana",
  "bsc",
  "binance",
  "binancecoin",
  "arbitrum",
  "base",
  "polygon",
  "matic",
  "avalanche",
  "avax",
  "optimism",
  "tron",
  "ton",
  "fantom",
  "cronos"
]);
const MEME_SCAN_TARGET_LIMIT = 200;
const MEME_MAX_PER_CHAIN = 4;
const MEME_DEX_CHAIN_SCAN_LIMIT = Number.POSITIVE_INFINITY;
const MEME_DEX_SEARCH_CONCURRENCY = 12;
const MEME_DEX_TOKENS_PER_CHAIN = 4;
const MEME_GECKO_SCAN_LIMIT = 24;
const MEME_DEX_PROFILE_LIMIT = 320;
const MEME_DISPLAY_LIMIT = 48;
const MEME_SURGE_THRESHOLD = 20;
const MEME_MIN_UNIQUE_CHAINS = 16;
const DEXSCREENER_CHAIN_NAMES = {
  solana: "Solana",
  ethereum: "Ethereum",
  eth: "Ethereum",
  bsc: "BNB Chain",
  binance: "BNB Chain",
  binancecoin: "BNB Chain",
  arbitrum: "Arbitrum",
  base: "Base",
  polygon: "Polygon",
  matic: "Polygon",
  avalanche: "Avalanche",
  avax: "Avalanche",
  optimism: "Optimism",
  fantom: "Fantom",
  ftm: "Fantom",
  cronos: "Cronos",
  cro: "Cronos",
  pulsechain: "PulseChain",
  linea: "Linea",
  scroll: "Scroll",
  blast: "Blast",
  mode: "Mode",
  zora: "Zora",
  sonic: "Sonic",
  robinhood: "Robinhood Chain",
  robinhoodchain: "Robinhood Chain",
  mantle: "Mantle",
  zksync: "zkSync",
  sei: "Sei",
  sui: "Sui",
  ton: "TON",
  tron: "Tron",
  celo: "Celo",
  gnosis: "Gnosis",
  xdai: "Gnosis",
  moonbeam: "Moonbeam",
  moonriver: "Moonriver",
  metis: "Metis",
  kava: "Kava",
  boba: "Boba",
  aurora: "Aurora",
  harmony: "Harmony",
  near: "NEAR",
  aptos: "Aptos",
  starknet: "Starknet",
  berachain: "Berachain",
  hyperliquid: "Hyperliquid",
  worldchain: "World Chain",
  abstract: "Abstract",
  ink: "Ink",
  soneium: "Soneium",
  unichain: "Unichain"
};
const MEME_COLD_FOCUS_NETWORKS = [
  "berachain",
  "zora",
  "mode",
  "blast",
  "scroll",
  "mantle",
  "linea",
  "zksync",
  "hyperliquid",
  "sei-network",
  "manta",
  "pulsechain",
  "ftm",
  "cro",
  "xdai",
  "celo",
  "moonbeam",
  "metis",
  "boba",
  "aurora",
  "kava",
  "opbnb",
  "core",
  "sui-network"
];
const NEW_CHAIN_DEX_SLUGS = {
  robinhoodchain: "robinhood",
  robinhood: "robinhood",
  cookiechain: "cookie",
  bittensor: "bittensor",
  canton: "canton",
  fluent: "fluent",
  pharos: "pharos",
  xlayer: "xlayer",
  vara: "vara",
  anubis: "anubis",
  rise: "rise",
  strato: "strato"
};

function resolveDexChainSlug(name, symbol) {
  const keys = [name, symbol].filter(Boolean).map(normalizeName);
  for (const key of keys) {
    if (NEW_CHAIN_DEX_SLUGS[key]) return NEW_CHAIN_DEX_SLUGS[key];
  }
  const norm = normalizeName(name);
  for (const [needle, slug] of Object.entries(NEW_CHAIN_DEX_SLUGS)) {
    if (norm.includes(needle) || needle.includes(norm)) return slug;
  }
  if (norm.length >= 3) return norm;
  return null;
}

const cache = {
  dashboard: null,
  at: 0,
  ttlMs: HEAVY_REFRESH_MS,
  refreshing: false,
  yields: null,
  yieldsAt: 0,
  yieldsTtlMs: YIELDS_REFRESH_MS,
  aux: null,
  auxAt: 0,
  auxTtlMs: HEAVY_REFRESH_MS,
  anomalies: null,
  anomalyAt: 0,
  anomalyTtlMs: LIGHT_REFRESH_MS,
  upcomingBoard: null,
  upcomingBoardAt: 0,
  upcomingBoardTtlMs: YIELDS_REFRESH_MS,
  memeMonitor: null,
  memeMonitorAt: 0,
  memeMonitorTtlMs: MEME_MONITOR_TTL_MS,
  flowMonitor: {
    bridgeEvents: [],
    lpEvents: [],
    baselines: {},
    liveRows: [],
    liveAt: 0,
    liveTtlMs: LIGHT_REFRESH_MS,
    lpScanOffset: 0,
    flowNetworkCount: 0,
    flowScannedNetworks: 0
  },
  protocolsCatalog: null,
  protocolsCatalogAt: 0,
  protocolsCatalogTtlMs: YIELDS_REFRESH_MS,
  chainWatchCache: new Map(),
  chainWatchTtlMs: HEAVY_REFRESH_MS,
  histSpots: null,
  histSpotsAt: 0,
  chainTvlChanges: {},
  chainTvlChangesAt: 0,
  chainTvlChangesTtlMs: HEAVY_REFRESH_MS,
  dexInflowCache: new Map(),
  stableInflowCache: new Map(),
  inflowCacheTtlMs: LIGHT_REFRESH_MS,
  pushContentFingerprint: "",
  pushContentFingerprintAt: 0
};

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    Pragma: "no-cache",
    Expires: "0"
  });
  res.end(JSON.stringify(body));
}

const ASSET_BUST_TARGETS = new Set([
  "app.js",
  "styles.css",
  "mobile-layout.css",
  "auth-membership.js",
  "auth-bundle.js"
]);

function getAssetVersion(fileName) {
  try {
    return Math.floor(fs.statSync(path.join(root, fileName)).mtimeMs);
  } catch {
    return Date.now();
  }
}

function bustAssetUrls(html) {
  return html.replace(/(href|src)="([^"?]+\.(?:js|css))(?:\?[^"]*)?"/gi, (match, attr, assetPath) => {
    const fileName = path.basename(assetPath);
    if (!ASSET_BUST_TARGETS.has(fileName)) return match;
    return `${attr}="${assetPath}?v=${getAssetVersion(fileName)}"`;
  });
}

function writeStaticFile(res, filePath, data) {
  const ext = path.extname(filePath).toLowerCase();
  const isHtml = ext === ".html";
  const headers = {
    "Content-Type": mime[ext] || "application/octet-stream",
    "Cache-Control": isHtml
      ? "no-store, no-cache, must-revalidate, max-age=0"
      : "no-cache, must-revalidate, max-age=0",
    Pragma: "no-cache",
    Expires: "0"
  };
  if (!isHtml) {
    headers.ETag = `"${getAssetVersion(path.basename(filePath))}"`;
  }
  res.writeHead(200, headers);
  res.end(data);
}

function normalizeName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function pctNum(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function chainDexRankingIsStale(rankings = {}) {
  for (const config of CORE_CHAINS) {
    const key = normalizeName(config.label);
    const row =
      rankings[key] ||
      rankings[config.label] ||
      Object.values(rankings).find(item => crossVerify.chainKeysMatch(item?.chainName, config.label));
    if (!row?.topDexes?.length) continue;
    if (!row.mainstreamFiltered) return true;
    if (row.topDexes.some(item => !crossVerify.isMainstreamDex(item.name, config.label))) return true;
  }
  return false;
}

function dashboardChainDexIsStale(dashboard) {
  for (const config of CORE_CHAINS) {
    const row = (dashboard?.chainDexInflow || []).find(item =>
      crossVerify.chainKeysMatch(item?.chainName, config.label)
    );
    if (!row?.topDexes?.length) continue;
    if (row.topDexes.some(item => !crossVerify.isMainstreamDex(item.name, config.label))) return true;
  }
  return false;
}

async function refreshChainDexRankings(chainNames = []) {
  const names = [...new Set((chainNames || []).filter(Boolean))];
  if (!names.length) return {};
  const mainstreamChainKeys = new Set(CORE_CHAINS.map(config => normalizeName(config.label)));
  return crossVerify.enrichChainDexRankings({}, names, {
    concurrency: 4,
    topN: 3,
    mainstreamChainKeys
  });
}

function assembleChainDexBoard(rankings, discoveredChains) {
  if (!rankings || !Object.keys(rankings).length) return [];
  const rows = [];
  const seen = new Set();

  for (const config of CORE_CHAINS) {
    const aliases = [...config.aliases, config.label].filter(Boolean);
    const match = crossVerify.findChainDexRanking(rankings, aliases);
    if (!match) continue;
    const key = normalizeName(config.label);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      chainName: config.label,
      chainSymbol: config.symbol,
      segment: "core",
      isNew: false,
      ageDays: null,
      totalVolume24h: match.totalVolume24h,
      topDexes: match.topDexes,
      source: "llama-dexs",
      sourceUrl: `https://defillama.com/chain/${encodeURIComponent(config.label)}`
    });
  }

  for (const chain of discoveredChains) {
    const match = crossVerify.findChainDexRanking(rankings, [chain.name]);
    if (!match) continue;
    const key = normalizeName(chain.name);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      chainName: chain.name,
      chainSymbol: chain.tokenSymbol || chain.name,
      segment: "new",
      isNew: true,
      ageDays: chain.ageDays,
      totalVolume24h: match.totalVolume24h,
      topDexes: match.topDexes,
      source: "llama-dexs",
      sourceUrl: chain.sourceUrl
    });
  }

  return rows.sort((a, b) => {
    if (a.segment !== b.segment) return a.segment === "core" ? -1 : 1;
    if (a.isNew !== b.isNew) return a.isNew ? 1 : -1;
    if (a.isNew && b.isNew) return (a.ageDays || 999) - (b.ageDays || 999);
    return b.totalVolume24h - a.totalVolume24h;
  });
}

function panelReady(verification) {
  return Boolean(verification && verification.okCount >= 1);
}

function gateList(data, verification) {
  return panelReady(verification) ? data : [];
}

function gateAnomalyList(items, verification) {
  return crossVerify.sortAnomalyRows(
    gateList(items, verification).map(item => crossVerify.normalizeAnomalyDisplay(item))
  );
}

function compareFlowRows(a, b) {
  const pctDiff = (Number(b.change1dPct) || 0) - (Number(a.change1dPct) || 0);
  if (pctDiff !== 0) return pctDiff;
  return (Number(b.valueUsd) || 0) - (Number(a.valueUsd) || 0);
}

function inflowEntryStale(kind, name) {
  const key = normalizeName(name);
  const cached = kind === "stable" ? cache.stableInflowCache.get(key) : cache.dexInflowCache.get(key);
  return !cached || Date.now() - cached.at >= cache.inflowCacheTtlMs;
}

function freshenDashboardPayload(dashboard) {
  if (!dashboard) return dashboard;
  const anomalies = crossVerify.sortAnomalyRows(
    (dashboard.anomalies || []).map(item => crossVerify.normalizeAnomalyDisplay(item))
  );
  const top = anomalies[0];
  const dexFeed = dashboard.dexFeed
    ? {
        ...dashboard.dexFeed,
        topChains: (dashboard.dexFeed.topChains || []).map(item => ({
          ...item,
          change1d: resolveCachedInflowChange("dex", item.name, item.change1d)
        })),
        topProtocols: (dashboard.dexFeed.topProtocols || []).map(item => ({
          ...item,
          change1d: resolveCachedInflowChange("dex", item.name, item.change1d)
        }))
      }
    : dashboard.dexFeed;
  return {
    ...dashboard,
    anomalies,
    dexFeed,
    topDexes: (dashboard.topDexes || []).map(item => ({
      ...item,
      change1d: resolveCachedInflowChange("dex", item.name, item.change1d)
    })),
    stablecoins: (dashboard.stablecoins || []).map(item => ({
      ...item,
      change1d: resolveCachedInflowChange("stable", item.name, item.change1d)
    })),
    metrics: dashboard.metrics
      ? {
          ...dashboard.metrics,
          topAnomalyHeadline: top?.headline || dashboard.metrics.topAnomalyHeadline || null
        }
      : dashboard.metrics
  };
}

function patchDashboardLightData(dashboard) {
  if (!dashboard) return dashboard;
  let patched = freshenDashboardPayload(dashboard);
  if (!cache.anomalies?.items?.length) return patched;

  const gated = gateAnomalyList(cache.anomalies.items, cache.anomalies.verification);
  const top = gated[0];
  return {
    ...patched,
    anomalies: gated,
    anomalyPushFeed: gateList(cache.anomalies.pushFeed || [], cache.anomalies.verification),
    anomalyMeta: {
      ...patched.anomalyMeta,
      scannedAt: cache.anomalies.scannedAt || patched.anomalyMeta?.scannedAt || null,
      count: gated.length,
      dualCount:
        cache.anomalies.dualCount ?? gated.filter(item => item.signalKind === "dual").length,
      scannedChains: cache.anomalies.scannedChains || patched.anomalyMeta?.scannedChains || 0,
      ready: panelReady(cache.anomalies.verification),
      verifiedSources: cache.anomalies.verification?.okCount || 0,
      philosophy: cache.anomalies.philosophy || patched.anomalyMeta?.philosophy || null
    },
    metrics: patched.metrics
      ? {
          ...patched.metrics,
          anomalyCount: gated.length,
          topAnomalyHeadline: top?.headline || patched.metrics.topAnomalyHeadline || null,
          topAnomalyChange: top?.change1dPct ?? patched.metrics.topAnomalyChange ?? null
        }
      : patched.metrics
  };
}

function resolveCachedInflowChange(kind, name, current) {
  if (Number.isFinite(current)) return current;
  const key = normalizeName(name);
  const cached = kind === "stable" ? cache.stableInflowCache.get(key) : cache.dexInflowCache.get(key);
  if (cached && Date.now() - cached.at < cache.inflowCacheTtlMs && Number.isFinite(cached.change1d)) {
    return cached.change1d;
  }
  return Number.isFinite(current) ? current : null;
}

async function ensureDashboardInflowMetrics(dashboard) {
  if (!dashboard) return dashboard;

  const missingDex = new Set();
  for (const item of dashboard.topDexes || []) {
    if (item?.name && (!Number.isFinite(item?.change1d) || inflowEntryStale("dex", item.name))) {
      missingDex.add(item.name);
    }
  }
  for (const item of dashboard.dexFeed?.topChains || []) {
    if (item?.name && (!Number.isFinite(item?.change1d) || inflowEntryStale("dex", item.name))) {
      missingDex.add(item.name);
    }
  }

  const missingStable = (dashboard.stablecoins || [])
    .filter(
      item =>
        item?.name && (!Number.isFinite(item?.change1d) || inflowEntryStale("stable", item.name))
    )
    .map(item => item.name);

  if (!missingDex.size && !missingStable.length) {
    return patchDashboardLightData(dashboard);
  }

  await Promise.all([
    ...[...missingDex].slice(0, 10).map(name => fetchDexChainSnapshot(name)),
    ...missingStable.slice(0, 6).map(name => fetchStablecoinChainSnapshot(name))
  ]);

  const patched = {
    ...dashboard,
    topDexes: (dashboard.topDexes || []).map(item => {
      const snap = cache.dexInflowCache.get(normalizeName(item.name));
      return {
        ...item,
        volume24h: snap?.volume24h ?? item.volume24h,
        change1d: snap?.change1d ?? item.change1d ?? null
      };
    }),
    stablecoins: (dashboard.stablecoins || []).map(item => {
      const snap = cache.stableInflowCache.get(normalizeName(item.name));
      return {
        ...item,
        circulatingUsd: snap?.circulatingUsd ?? item.circulatingUsd,
        change1d: snap?.change1d ?? item.change1d ?? null
      };
    }),
    dexFeed: dashboard.dexFeed
      ? {
          ...dashboard.dexFeed,
          topChains: (dashboard.dexFeed.topChains || []).map(item => {
            const snap = cache.dexInflowCache.get(normalizeName(item.name));
            return {
              ...item,
              volume24h: snap?.volume24h ?? item.volume24h,
              change1d: snap?.change1d ?? item.change1d ?? null
            };
          }),
          topProtocols: dashboard.dexFeed.topProtocols || []
        }
      : dashboard.dexFeed
  };

  return patchDashboardLightData(patched);
}

function gateDexFeed(feed, verification) {
  if (panelReady(verification)) return feed;
  return { topChains: [], topProtocols: [], total24h: 0, change1d: null };
}

function panelMeta(verification) {
  return {
    ready: panelReady(verification),
    verifiedSources: verification?.okCount || 0,
    requiredSources: verification?.required || 3
  };
}

function dashboardHasRealData(dashboard) {
  return Boolean(
    dashboard &&
      Array.isArray(dashboard.chains) &&
      dashboard.chains.length > 0 &&
      Array.isArray(dashboard.tvlRanking) &&
      dashboard.tvlRanking.length > 0 &&
      Array.isArray(dashboard.protocols) &&
      dashboard.protocols.length > 0 &&
      Array.isArray(dashboard.dexFeed?.topChains) &&
      dashboard.dexFeed.topChains.length > 0
  );
}

function hasDexFeedData(dashboard) {
  return Boolean(
    dashboard &&
      Array.isArray(dashboard.dexFeed?.topChains) &&
      dashboard.dexFeed.topChains.length > 0 &&
      Array.isArray(dashboard.dexFeed?.topProtocols) &&
      dashboard.dexFeed.topProtocols.length > 0
  );
}

function hasUpcomingData(dashboard) {
  return Boolean(dashboard && Array.isArray(dashboard.upcomingMainnets) && dashboard.upcomingMainnets.length > 0);
}

function mergeDashboardWithPrevious(nextDashboard, previousDashboard) {
  if (!nextDashboard || !previousDashboard) return nextDashboard;
  const merged = { ...nextDashboard };
  if (!hasDexFeedData(nextDashboard) && hasDexFeedData(previousDashboard)) {
    merged.dexFeed = previousDashboard.dexFeed;
    merged.chainDexInflow = previousDashboard.chainDexInflow || merged.chainDexInflow;
    merged.topDexes = previousDashboard.topDexes || merged.topDexes;
    merged.metrics = {
      ...merged.metrics,
      dexVolume24h: previousDashboard.metrics?.dexVolume24h || merged.metrics?.dexVolume24h || 0,
      dexChainCount: previousDashboard.metrics?.dexChainCount || merged.metrics?.dexChainCount || 0,
      topDexChain: previousDashboard.metrics?.topDexChain || merged.metrics?.topDexChain || null,
      topDexVolume: previousDashboard.metrics?.topDexVolume || merged.metrics?.topDexVolume || null
    };
    if (merged.panels?.inflow && previousDashboard.panels?.inflow) merged.panels.inflow = previousDashboard.panels.inflow;
    if (merged.panels?.pools && previousDashboard.panels?.pools) merged.panels.pools = previousDashboard.panels.pools;
  }
  if (!hasUpcomingData(nextDashboard) && hasUpcomingData(previousDashboard)) {
    merged.upcomingMainnets = previousDashboard.upcomingMainnets;
    merged.upcomingMeta = previousDashboard.upcomingMeta || merged.upcomingMeta;
    merged.metrics = {
      ...merged.metrics,
      upcomingMainnets: previousDashboard.metrics?.upcomingMainnets || merged.metrics?.upcomingMainnets || 0
    };
    if (merged.panels?.upcoming && previousDashboard.panels?.upcoming) merged.panels.upcoming = previousDashboard.panels.upcoming;
  }
  return merged;
}

function hydrateChainlist(chainlist) {
  if (!chainlist) return null;
  const byChainId =
    chainlist.byChainId instanceof Map
      ? chainlist.byChainId
      : new Map(Object.entries(chainlist.byChainId || {}));
  const byName = new Map();
  const allItems = [...(chainlist.items || []), ...(chainlist.incubatingMainnets || [])];
  for (const item of allItems) {
    byName.set(normalizeName(item.name), item);
    if (item.title) byName.set(normalizeName(item.title), item);
  }
  return { ...chainlist, byChainId, byName };
}

function enrichChainNetworkMeta(chain, chainlist) {
  if (!chain) return chain;
  const hydrated = hydrateChainlist(chainlist);
  const listed =
    chain.chainId != null && hydrated?.byChainId
      ? hydrated.byChainId.get(String(chain.chainId))
      : hydrated?.byName?.get(normalizeName(chain.name));
  const chainlistUrl = chain.chainId ? `https://chainlist.org/chain/${chain.chainId}` : null;
  if (!listed) {
    return { ...chain, explorerUrl: null, websiteUrl: null, rpcUrls: [], chainlistUrl, nativeCurrency: null };
  }
  return {
    ...chain,
    explorerUrl: listed.explorers?.[0]?.url || null,
    websiteUrl: listed.infoURL || null,
    rpcUrls: Array.isArray(listed.rpc) ? listed.rpc.filter(Boolean).slice(0, 3) : [],
    nativeCurrency: listed.nativeCurrency || null,
    chainlistUrl
  };
}

async function attachChainTvlChanges(ranking, { limit = 30, force = false } = {}) {
  const rows = ranking || [];
  if (!rows.length) return rows;

  const stale = force || Date.now() - cache.chainTvlChangesAt >= cache.chainTvlChangesTtlMs;
  const top = rows.slice(0, limit);
  const needsFetch =
    stale ||
    top.some(item => !Number.isFinite(cache.chainTvlChanges[normalizeName(item.name)]));

  if (needsFetch) {
    const enriched = await crossVerify.enrichChainsWithTvlChange1d(top, {
      limit: top.length,
      concurrency: 6
    });
    for (const item of enriched) {
      if (Number.isFinite(item.change1d)) {
        cache.chainTvlChanges[normalizeName(item.name)] = item.change1d;
      }
    }
    cache.chainTvlChangesAt = Date.now();
  }

  return rows.map(item => ({
    ...item,
    change1d: Number.isFinite(cache.chainTvlChanges[normalizeName(item.name)])
      ? cache.chainTvlChanges[normalizeName(item.name)]
      : null
  }));
}

function buildDexFeed(aux) {
  const dexs = aux?.dexs;
  if (!dexs?.ok) {
    return { topChains: [], topProtocols: [], total24h: 0, change1d: null };
  }
  const topChains = (dexs.top || []).slice(0, 5).map((item, index) => ({
    rank: index + 1,
    name: item.name,
    volume24h: num(item.volume24h),
    change1d: item.change1d ?? null,
    source: "llama-dexs",
    sourceUrl: `https://defillama.com/chain/${encodeURIComponent(item.name)}`
  }));
  const topProtocols = (dexs.topProtocols || []).slice(0, 8).map((item, index) => ({
    rank: index + 1,
    name: item.name,
    volume24h: num(item.volume24h),
    change1d: item.change1d,
    source: "llama-dexs",
    sourceUrl: item.slug ? `https://defillama.com/protocol/${encodeURIComponent(item.slug)}` : "https://defillama.com/dexs"
  }));
  return {
    topChains,
    topProtocols,
    total24h: num(dexs.total24h),
    change1d: dexs.change1d
  };
}

function poolSignal(pool) {
  if (pool.reserveUsd >= 50_000 && pool.volumeH1 >= 25_000) return "strong";
  if (pool.reserveUsd >= 10_000 || pool.volumeH1 >= 8_000) return "watch";
  return "thin";
}

function sourceEntry(meta, ok, detail, count = 0) {
  return {
    id: meta.id,
    name: meta.name,
    url: meta.url,
    api: meta.api,
    fields: meta.fields,
    ok,
    detail,
    count,
    checkedAt: new Date().toISOString()
  };
}

async function fetchJson(url, label, { timeoutMs = 12_000, retries = 1 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      if (typeof fetch === "function") {
  const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetch(url, {
            headers: {
              accept: "application/json",
              "user-agent": "ChainHunter/0.5 (+local; real-data cross-verify)"
            },
            signal: controller.signal
          });
          const body = await response.text();
          if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
          return JSON.parse(body);
        } finally {
          clearTimeout(timeout);
        }
      }

      return await new Promise((resolve, reject) => {
        const request = https.get(
          url,
          {
      family: 4,
            timeout: timeoutMs,
      headers: {
              accept: "application/json",
              "user-agent": "ChainSonar/0.5 (+local; real-data cross-verify)"
      }
          },
          response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`${label} HTTP ${response.statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(new Error(`${label} invalid JSON: ${error.message}`));
        }
      });
          }
        );
        request.on("timeout", () => request.destroy(new Error(`${label} timeout`)));
        request.on("error", error => reject(new Error(`${label}: ${error.message}`)));
      });
    } catch (error) {
      lastError = error;
      if (attempt < retries) await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
    }
  }
  if (process.platform === "win32") {
    try {
      return await fetchJsonViaPowerShell(url, label, timeoutMs);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function fetchJsonViaPowerShell(url, label, timeoutMs) {
  return new Promise((resolve, reject) => {
    const script = [
      "& {",
      "$ProgressPreference='SilentlyContinue';",
      "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;",
      "$targetUrl=$env:CHAINSONAR_FETCH_URL;",
      "$timeoutSec=[int]$env:CHAINSONAR_FETCH_TIMEOUT;",
      "$headers=@{Accept='application/json';'User-Agent'='ChainSonar/0.5 (+local; real-data cross-verify)'};",
      "$response=Invoke-WebRequest -Uri $targetUrl -Headers $headers -UseBasicParsing -TimeoutSec $timeoutSec;",
      "$response.Content",
      "}"
    ].join(" ");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      {
        timeout: timeoutMs + 5_000,
        maxBuffer: 12 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          CHAINSONAR_FETCH_URL: url,
          CHAINSONAR_FETCH_TIMEOUT: String(Math.max(5, Math.ceil(timeoutMs / 1000)))
        }
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`${label} PowerShell fallback failed: ${stderr || error.message}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseError) {
          reject(new Error(`${label} PowerShell JSON parse failed: ${parseError.message}`));
        }
      }
    );
  });
}

async function readState() {
  try {
    const state = JSON.parse(await fsp.readFile(statePath, "utf8"));
    if (!state.tvlBornAt) state.tvlBornAt = {};
    return state;
  } catch {
    return { firstSeen: {}, tvlBornAt: {}, seededAt: null, updatedAt: null };
  }
}

async function writeState(state) {
  await fsp.writeFile(statePath, JSON.stringify(state, null, 2), "utf8");
}

function buildUsage(chain) {
  if (chain.chainId) {
    return `Chain ID ${chain.chainId}; add this network in wallet via Chainlist/official RPC; monitor native DEX, bridge, new pools, stable depth and top holders.`;
  }
  return "Non-EVM or no public Chain ID yet; follow official explorer, bridge and wallet docs; prioritize native DEX and stablecoin pool monitoring after launch.";
}

function firstPositiveTvlDate(history) {
  if (!Array.isArray(history)) return null;
  for (const row of history) {
    if (num(row.tvl) > 0 && Number.isFinite(Number(row.date))) {
      return new Date(Number(row.date) * 1000).toISOString();
    }
  }
  return null;
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function resolveTvlBornAt(chainName, state) {
  const key = normalizeName(chainName);
  if (Object.prototype.hasOwnProperty.call(state.tvlBornAt, key)) {
    return state.tvlBornAt[key];
  }
  try {
    const history = await fetchJson(
      `https://api.llama.fi/v2/historicalChainTvl/${encodeURIComponent(chainName)}`,
      `DefiLlama hist ${chainName}`,
      { timeoutMs: 12_000, retries: 0 }
    );
    const bornAt = firstPositiveTvlDate(history);
    state.tvlBornAt[key] = bornAt;
    return bornAt;
  } catch {
    return undefined;
  }
}

async function discoverNewMainnets(llamaChains, state, { fetchBudget = 24 } = {}) {
  const candidates = llamaChains
    .filter(chain => !ESTABLISHED_CHAINS.has(normalizeName(chain.name)))
    .filter(chain => num(chain.tvl) > 0 || chain.chainId);

  const uncachedAll = candidates.filter(
    chain => !Object.prototype.hasOwnProperty.call(state.tvlBornAt, normalizeName(chain.name))
  );

  const priorityNames = new Set(
    ["Robinhood Chain", "CookieChain", "Intuition", "MegaETH", "Stable", "Monad", "Plasma", "Camp Network"]
      .map(normalizeName)
  );
  const priority = uncachedAll.filter(chain => priorityNames.has(normalizeName(chain.name)));
  const lowTvl = [...uncachedAll].sort((a, b) => num(a.tvl) - num(b.tvl));
  const highTvl = [...uncachedAll].sort((a, b) => num(b.tvl) - num(a.tvl));

  const toFetch = [];
  const seen = new Set();
  for (const chain of [...priority, ...lowTvl.slice(0, 14), ...highTvl.slice(0, 14)]) {
    const key = normalizeName(chain.name);
    if (seen.has(key)) continue;
    seen.add(key);
    toFetch.push(chain);
    if (toFetch.length >= fetchBudget) break;
  }

  if (toFetch.length) {
    await mapLimit(toFetch, 4, chain => resolveTvlBornAt(chain.name, state));
  }

  const now = Date.now();
  const maxAgeMs = NEW_MAINNET_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

  return candidates
    .map(chain => {
      const key = normalizeName(chain.name);
      const bornAt = state.tvlBornAt[key];
      if (!bornAt) return null;
      const bornMs = Date.parse(bornAt);
      if (!Number.isFinite(bornMs)) return null;
      const ageDays = Math.max(0, Math.round((now - bornMs) / 86400000));
      if (now - bornMs > maxAgeMs) return null;
      return {
        name: chain.name,
        tokenSymbol: chain.tokenSymbol || "",
        chainId: chain.chainId || null,
        tvl: num(chain.tvl),
        mainnetSince: bornAt,
        ageDays,
        isBrandNew: ageDays <= 7,
        isFresh: ageDays <= 30,
        intro: resolveChainIntro({ name: chain.name, chainId: chain.chainId }),
        usage: buildUsage(chain),
        source: "defillama",
        sourceUrl: `https://defillama.com/chain/${encodeURIComponent(chain.name)}`,
        evidence: `DefiLlama 历史 TVL 首次 > 0：${bornAt.slice(0, 10)}（近 ${NEW_MAINNET_MAX_AGE_DAYS} 天内视为新主网）`
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.ageDays - b.ageDays || b.tvl - a.tvl)
    .slice(0, 20);
}

async function bootstrapStorage() {
  if (!isVercel()) return;
  const dir = require("./storage-path").dataDir();
  await fsp.mkdir(dir, { recursive: true });
  const seedFiles = [
    ["dashboard-cache.json", null],
    ["membership-store.json", JSON.stringify({ users: {} }, null, 2)],
    ["watch-store.json", JSON.stringify({ users: {} }, null, 2)],
    ["chain-state.json", JSON.stringify({ tvlBornAt: {} }, null, 2)]
  ];
  for (const [name, fallback] of seedFiles) {
    const dest = path.join(dir, name);
    try {
      await fsp.access(dest);
      continue;
    } catch {
      // seed below
    }
    try {
      await fsp.copyFile(path.join(root, name), dest);
    } catch {
      if (fallback != null) await fsp.writeFile(dest, fallback, "utf8");
    }
  }
}

async function loadDiskCache() {
  try {
    const raw = JSON.parse(await fsp.readFile(cachePath, "utf8"));
    if (raw && raw.dashboard && dashboardHasRealData(raw.dashboard)) {
      cache.dashboard = raw.dashboard;
      cache.at = raw.at || 0;
      cache.yields = raw.yields || null;
      cache.yieldsAt = raw.yieldsAt || 0;
      cache.aux = raw.aux || null;
      cache.auxAt = raw.auxAt || 0;
      cache.histSpots = raw.histSpots || null;
      cache.histSpotsAt = raw.histSpotsAt || 0;
      cache.upcomingBoard = raw.upcomingBoard || null;
      cache.upcomingBoardAt = raw.upcomingBoardAt || 0;
      cache.memeMonitor = raw.memeMonitor || null;
      cache.memeMonitorAt = raw.memeMonitorAt || 0;
      cache.flowMonitor = {
        bridgeEvents: Array.isArray(raw.flowMonitor?.bridgeEvents) ? raw.flowMonitor.bridgeEvents : [],
        lpEvents: Array.isArray(raw.flowMonitor?.lpEvents) ? raw.flowMonitor.lpEvents : [],
        baselines: raw.flowMonitor?.baselines || {},
        liveRows: Array.isArray(raw.flowMonitor?.liveRows) ? raw.flowMonitor.liveRows : [],
        liveAt: raw.flowMonitor?.liveAt || 0,
        liveTtlMs: LIGHT_REFRESH_MS,
        lpScanOffset: raw.flowMonitor?.lpScanOffset || 0,
        flowNetworkCount: raw.flowMonitor?.flowNetworkCount || 0,
        flowScannedNetworks: raw.flowMonitor?.flowScannedNetworks || 0
      };
      console.log(`Loaded disk cache from ${new Date(cache.at).toISOString()}`);
      if (cache.aux?.dexs && !cache.aux.dexs.chainDexRankings) {
        cache.auxAt = 0;
      }
      const solRanking = cache.aux?.dexs?.chainDexRankings?.solana;
      if (chainDexRankingIsStale(cache.aux?.dexs?.chainDexRankings || {})) {
        cache.auxAt = 0;
      } else if (solRanking?.topDexes?.length && !solRanking.mainstreamFiltered) {
        cache.auxAt = 0;
      }
      if (dashboardChainDexIsStale(cache.dashboard)) {
        cache.at = 0;
        cache.auxAt = 0;
      }
      if (cache.aux?.chainlist && !cache.aux.chainlist.incubatingMainnets) {
        cache.auxAt = 0;
      }
      if (!cache.upcomingBoard) {
        cache.upcomingBoardAt = 0;
      }
    } else if (raw?.dashboard) {
      cache.dashboard = null;
      cache.at = 0;
      console.log("Ignored disk cache because it did not contain complete real dashboard data");
    }
  } catch {
    // no cache yet
  }
}

async function saveDiskCache() {
  try {
    await fsp.writeFile(
      cachePath,
      JSON.stringify({
        at: cache.at,
        yieldsAt: cache.yieldsAt,
        yields: cache.yields,
        auxAt: cache.auxAt,
        aux: cache.aux,
        histSpotsAt: cache.histSpotsAt,
        histSpots: cache.histSpots,
        upcomingBoardAt: cache.upcomingBoardAt,
        upcomingBoard: cache.upcomingBoard,
        memeMonitorAt: cache.memeMonitorAt,
        memeMonitor: cache.memeMonitor,
        flowMonitor: cache.flowMonitor,
        dashboard: cache.dashboard
      }),
      "utf8"
    );
  } catch (error) {
    console.error("Failed to save cache:", error.message);
  }
}

async function fetchProtocolSurgeCandidates() {
  try {
    const json = await fetchJson("https://api.llama.fi/protocols", "DefiLlama protocols surge scan", {
      timeoutMs: 25_000,
      retries: 1
    });
    if (!Array.isArray(json)) return [];
    return json.filter(item => crossVerify.isValidSurgeChange(item.change_1d) && num(item.tvl) >= 100_000);
  } catch {
    return [];
  }
}

function pairTimeValue(pair, key, frame) {
  return num(pair?.[key]?.[frame]);
}

function paceSurgePct(current24h, recent, multiplier) {
  const baseline = num(recent) * multiplier;
  if (baseline <= 0 || num(current24h) <= 0) return null;
  return ((num(current24h) - baseline) / baseline) * 100;
}

function memeStrongMover(priceChange24h, volume24h) {
  return num(priceChange24h) >= 25 && num(volume24h) >= 2_000;
}

function parseDexScreenerBoostUrl(url) {
  const match = String(url || "").match(/dexscreener\.com\/([^/]+)\/([0-9a-zA-Z]+)/i);
  if (!match) return null;
  return { chainId: match[1], tokenAddress: match[2] };
}

function diversifyGeckoNetworkOrder(networkIds, targetByNetwork) {
  const buckets = new Map();
  for (const networkId of networkIds) {
    const target = targetByNetwork.get(networkId);
    const bucketKey = normalizeName(target?.chainName || networkId);
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push(networkId);
  }
  const ordered = [];
  const keys = [...buckets.keys()];
  let round = 0;
  while (ordered.length < networkIds.length) {
    let picked = false;
    for (const key of keys) {
      const bucket = buckets.get(key);
      if (round < bucket.length) {
        ordered.push(bucket[round]);
        picked = true;
      }
    }
    if (!picked) break;
    round += 1;
  }
  return ordered;
}

function ensureMemeChainDiversity(rows, { maxTotal = MEME_DISPLAY_LIMIT, maxPerChain = MEME_MAX_PER_CHAIN } = {}) {
  if (!rows.length) return rows;
  const dominantCap = Math.max(2, Math.ceil(maxTotal / Math.max(MEME_MIN_UNIQUE_CHAINS, 8)));
  const byChain = groupMemeSignalsByChain(rows);
  const diversified = roundRobinMemePick(byChain, { maxPerChain: Math.min(maxPerChain, dominantCap), maxTotal });
  if (diversified.length >= maxTotal) return diversified.slice(0, maxTotal);
  const covered = new Set(diversified.map(item => normalizeName(item.chainName || item.chain)));
  const remainder = rows.filter(item => !covered.has(normalizeName(item.chainName || item.chain)));
  const supplement = roundRobinMemePick(groupMemeSignalsByChain(remainder), {
    maxPerChain: 2,
    maxTotal: maxTotal - diversified.length
  });
  return [...diversified, ...supplement].slice(0, maxTotal);
}

function isMemeLikeToken(pair, boost) {
  const text = [
    pair?.baseToken?.symbol,
    pair?.baseToken?.name,
    pair?.quoteToken?.symbol,
    pair?.dexId,
    pair?.labels?.join(" "),
    boost?.description,
    boost?.url
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return /meme|pepe|doge|shib|inu|cat|frog|moon|pump|bonk|floki|trump|ai|baby|wojak|degen|cto|mascot/.test(text);
}

function memeSurgeHits(priceChange24h, volumeSurgePct, holderSurgePct, threshold = MEME_SURGE_THRESHOLD) {
  return [
    num(priceChange24h) >= threshold,
    num(volumeSurgePct) >= threshold,
    num(holderSurgePct) >= threshold
  ].filter(Boolean).length;
}

function buildMemeSignal(pair, boost, chainMeta = null, { minHits = 2 } = {}) {
  const priceChange24h = num(pair?.priceChange?.h24);
  const volume24h = pairTimeValue(pair, "volume", "h24");
  const txns24h = pairTimeValue(pair, "txns", "h24");
  const buys24h = num(pair?.txns?.h24?.buys);
  const volumeSurgePct = Math.max(
    paceSurgePct(volume24h, pairTimeValue(pair, "volume", "h6"), 4) ?? -Infinity,
    paceSurgePct(volume24h, pairTimeValue(pair, "volume", "h1"), 24) ?? -Infinity
  );
  const holderSurgePct = Math.max(
    paceSurgePct(buys24h, num(pair?.txns?.h6?.buys), 4) ?? -Infinity,
    paceSurgePct(buys24h, num(pair?.txns?.h1?.buys), 24) ?? -Infinity,
    paceSurgePct(txns24h, num(pair?.txns?.h6?.buys) + num(pair?.txns?.h6?.sells), 4) ?? -Infinity
  );
  const surgeHits = memeSurgeHits(priceChange24h, volumeSurgePct, holderSurgePct);
  const strongMover = memeStrongMover(priceChange24h, volume24h);
  if (surgeHits < 2 && !strongMover) return null;
  if (!pair?.baseToken?.address || !pair?.baseToken?.symbol) return null;

  const chain = pair.chainId || boost?.chainId || "unknown";
  const effectiveHits = surgeHits >= 2 ? surgeHits : 1;
  return finalizeMemeSignal(
    {
      tokenSymbol: pair.baseToken.symbol,
      tokenName: pair.baseToken.name || pair.baseToken.symbol,
      chain,
      chainName: chainMeta?.chainName || chain,
      chainTier: chainMeta?.tier || null,
      chainTvl: chainMeta?.tvl ?? null,
      ageDays: chainMeta?.ageDays ?? null,
      contractAddress: pair.baseToken.address,
      pairAddress: pair.pairAddress || null,
      marketCapUsd: num(pair.marketCap) || num(pair.fdv),
      fdvUsd: num(pair.fdv),
      volume24h,
      priceChange24h,
      holderSurgePct,
      volumeSurgePct,
      surgeHits: effectiveHits,
      surgeTier: effectiveHits >= 3 ? "triple" : effectiveHits >= 2 ? "dual" : "mover",
      buys24h,
      txns24h,
      dex: pair.dexId || null,
      sourceUrl: pair.url || boost?.url || "https://dexscreener.com",
      source: "dexscreener",
      detectedAt: new Date().toISOString()
    },
    chainMeta
  );
}

function memeTierPriority(tier) {
  if (tier === "new") return 300;
  if (tier === "cold") return 220;
  if (tier === "emerging") return 180;
  if (tier === "upcoming") return 140;
  return 0;
}

function finalizeMemeSignal(signal, chainMeta = null) {
  if (!signal) return null;
  const enriched = {
    ...signal,
    chainGasSymbol: chainMeta?.gasSymbol || chainMeta?.tokenSymbol || signal.chainGasSymbol || null
  };
  return chainWatch.isEligibleColdMemeToken(enriched) ? enriched : null;
}

function shouldKeepMemeSignal(item) {
  if (!chainWatch.isEligibleColdMemeToken(item)) return false;
  if (String(item?.source || "").startsWith("dexscreener")) return true;
  const chainKey = normalizeName(item?.chainName || item?.chain);
  if (crossVerify.isMajorChainName(chainKey)) return false;
  if (MEME_MAJOR_DEX_CHAINS.has(chainKey) && item?.chainTier !== "new") return false;
  if (MEME_MAJOR_GECKO_NETWORKS.has(String(item?.chain || "").toLowerCase()) && item?.chainTier !== "new") {
    return false;
  }
  return true;
}

function memeSignalScore(item) {
  const surge = num(item?.priceChange24h) + num(item?.volumeSurgePct) + num(item?.holderSurgePct);
  const tierBoost = memeTierPriority(item?.chainTier) * 1000;
  const tripleBoost = (item?.surgeHits ?? 3) >= 3 ? 500 : 0;
  return tierBoost + tripleBoost + surge;
}

function groupMemeSignalsByChain(rows) {
  const byChain = new Map();
  for (const item of rows) {
    const chainKey = normalizeName(item.chainName || item.chain);
    if (!byChain.has(chainKey)) byChain.set(chainKey, []);
    byChain.get(chainKey).push(item);
  }
  for (const [, items] of byChain) {
    items.sort((a, b) => memeSignalScore(b) - memeSignalScore(a));
  }
  return byChain;
}

function roundRobinMemePick(byChain, { maxPerChain = MEME_MAX_PER_CHAIN, maxTotal = 30, skipChains = new Set() } = {}) {
  const buckets = [...byChain.entries()]
    .filter(([chainKey]) => !skipChains.has(chainKey))
    .map(([chainKey, items]) => ({ chainKey, items }))
    .sort((a, b) => memeSignalScore(b.items[0]) - memeSignalScore(a.items[0]));
  const result = [];
  const counts = new Map();
  let round = 0;
  while (result.length < maxTotal) {
    let picked = false;
    for (const bucket of buckets) {
      if (round >= bucket.items.length) continue;
      const used = counts.get(bucket.chainKey) || 0;
      if (used >= maxPerChain) continue;
      result.push(bucket.items[round]);
      counts.set(bucket.chainKey, used + 1);
      picked = true;
      if (result.length >= maxTotal) break;
    }
    if (!picked) break;
    round += 1;
  }
  return result;
}

function uniqueMemeSignals(rows, { maxPerChain = MEME_MAX_PER_CHAIN, maxTotal = MEME_DISPLAY_LIMIT, sortByVolume = false } = {}) {
  const seen = new Set();
  const deduped = rows
    .filter(Boolean)
    .filter(shouldKeepMemeSignal)
    .filter(item => {
      const key = `${item.chain}:${item.contractAddress}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const volumeFirst =
    sortByVolume || deduped.every(item => String(item?.source || "").startsWith("dexscreener"));
  if (volumeFirst) {
    return deduped
      .sort(
        (a, b) =>
          num(b.volume24h) - num(a.volume24h) ||
          Math.abs(num(b.priceChange24h)) - Math.abs(num(a.priceChange24h)) ||
          memeSignalScore(b) - memeSignalScore(a)
      )
      .slice(0, maxTotal);
  }

  const trendingRows = deduped
    .filter(item => item.surgeTier === "trending")
    .sort((a, b) => num(b.trendingScore) - num(a.trendingScore));
  let result = roundRobinMemePick(groupMemeSignalsByChain(trendingRows), {
    maxPerChain: 2,
    maxTotal
  });

  const usedKeys = new Set(result.map(item => `${item.chain}:${item.contractAddress}`.toLowerCase()));
  const appendUnique = list => {
    for (const item of list) {
      const key = `${item.chain}:${item.contractAddress}`.toLowerCase();
      if (usedKeys.has(key)) continue;
      result.push(item);
      usedKeys.add(key);
      if (result.length >= maxTotal) break;
    }
  };

  const tripleRows = deduped
    .filter(item => (item.surgeHits ?? 3) >= 3 && item.surgeTier !== "trending")
    .sort((a, b) => memeSignalScore(b) - memeSignalScore(a));
  appendUnique(roundRobinMemePick(groupMemeSignalsByChain(tripleRows), { maxPerChain, maxTotal }));

  if (result.length < maxTotal) {
    const dualRows = deduped.filter(item => item.surgeHits === 2 && item.surgeTier !== "trending");
    appendUnique(
      roundRobinMemePick(groupMemeSignalsByChain(dualRows), {
        maxPerChain: 2,
        maxTotal: maxTotal - result.length
      })
    );
  }

  if (result.length < maxTotal) {
    const moverRows = deduped.filter(item => item.surgeTier === "mover");
    appendUnique(
      roundRobinMemePick(groupMemeSignalsByChain(moverRows), {
        maxPerChain: 2,
        maxTotal: maxTotal - result.length
      })
    );
  }

  if (result.length < maxTotal) {
    appendUnique(
      roundRobinMemePick(groupMemeSignalsByChain(trendingRows), {
        maxPerChain: 2,
        maxTotal: maxTotal - result.length
      })
    );
  }

  result = ensureMemeChainDiversity(result, { maxTotal, maxPerChain });
  return result.slice(0, maxTotal);
}

async function resolveLlamaChainsForMeme() {
  try {
    const json = await fetchJson("https://api.llama.fi/v2/chains", "DefiLlama chains meme scan", {
      timeoutMs: 12_000,
      retries: 1
    });
    if (Array.isArray(json) && json.length) return json;
  } catch {
    // fall through to dashboard cache
  }
  if (cache.dashboard?.tvlRanking?.length) {
    return cache.dashboard.tvlRanking.map(item => ({
      name: item.name,
      tokenSymbol: item.tokenSymbol,
      tvl: item.tvl,
      chainId: item.chainId
    }));
  }
  return [];
}

function buildMemeScanTargets({ newChains = [], llamaChains = [], upcomingChains = [] } = {}) {
  const targets = new Map();

  const upsertTarget = (networkId, meta) => {
    if (!networkId) return;
    const existing = targets.get(networkId);
    if (!existing || meta.priority > existing.priority) {
      targets.set(networkId, meta);
    }
  };

  for (const chain of newChains || []) {
    const networkId = chainWatch.resolveGeckoNetwork(chain.tokenSymbol, chain.name);
    const dexChainSlug = resolveDexChainSlug(chain.name, chain.tokenSymbol);
    const key = networkId || (dexChainSlug ? `dex:${dexChainSlug}` : null);
    if (!key) continue;
    upsertTarget(key, {
      networkId,
      dexChainSlug,
      chainName: chain.name,
      gasSymbol: chain.tokenSymbol || null,
      tier: "new",
      tvl: num(chain.tvl),
      ageDays: chain.ageDays ?? null,
      priority: 300 - Math.min(num(chain.ageDays), 90)
    });
  }

  const coldLlamaChains = (llamaChains || [])
    .filter(chain => !crossVerify.isMajorChainName(chain.name))
    .map(chain => ({ ...chain, tier: crossVerify.chainColdTier(chain.tvl) }))
    .filter(chain => chain.tier === "cold" || chain.tier === "emerging")
    .sort((a, b) => num(a.tvl) - num(b.tvl));

  for (const chain of coldLlamaChains) {
    const networkId = chainWatch.resolveGeckoNetwork(chain.tokenSymbol, chain.name);
    const dexChainSlug = resolveDexChainSlug(chain.name, chain.tokenSymbol);
    const key = networkId || (dexChainSlug ? `dex:${dexChainSlug}` : null);
    if (!key) continue;
    if (networkId && MEME_MAJOR_GECKO_NETWORKS.has(networkId)) continue;
    upsertTarget(key, {
      networkId,
      dexChainSlug: dexChainSlug || networkId || null,
      chainName: chain.name,
      gasSymbol: chain.tokenSymbol || null,
      tier: chain.tier,
      tvl: num(chain.tvl),
      ageDays: null,
      priority: chain.tier === "cold" ? 220 : 180
    });
  }

  for (const chain of upcomingChains || []) {
    const name = chain.name || chain.title;
    const networkId = chainWatch.resolveGeckoNetwork(chain.nativeCurrency?.symbol, name);
    if (!networkId) continue;
    upsertTarget(networkId, {
      networkId,
      chainName: name,
      gasSymbol: chain.nativeCurrency?.symbol || null,
      tier: "upcoming",
      tvl: 0,
      ageDays: null,
      priority: 140
    });
  }

  for (const networkId of MEME_COLD_FOCUS_NETWORKS) {
    if (!targets.has(networkId)) {
      upsertTarget(networkId, {
        networkId,
        chainName: networkId,
        tier: "cold",
        tvl: null,
        ageDays: null,
        priority: 120
      });
    }
  }

  return [...targets.values()].sort((a, b) => b.priority - a.priority);
}

function prioritizeMemeScanTargets(targets = [], limit = MEME_SCAN_TARGET_LIMIT) {
  return [...targets].sort((a, b) => b.priority - a.priority).slice(0, limit);
}

function isMemeMetaStale(meta) {
  if (!meta) return true;
  if (meta.focus === "dexscreener-chains") {
    return !num(meta.dexChainCount) || meta.uniqueChains == null;
  }
  const programmable = num(meta.programmableChains || meta.scannedChains);
  return programmable < 200 || meta.uniqueChains == null;
}

const geckoNetworkCatalogCache = { at: 0, networks: [] };
const geckoPoolsCache = new Map();

async function fetchGeckoNetworkCatalog() {
  const ttlMs = 12 * 60 * 60_000;
  if (Date.now() - geckoNetworkCatalogCache.at < ttlMs && geckoNetworkCatalogCache.networks.length) {
    return geckoNetworkCatalogCache.networks;
  }
  const networks = [];
  for (let page = 1; page <= 10; page += 1) {
    try {
      const data = await fetchJsonViaPowerShell(
        `https://api.geckoterminal.com/api/v2/networks?page=${page}`,
        `Gecko networks page ${page}`,
        12_000
      );
      const batch = Array.isArray(data.data) ? data.data : [];
      if (!batch.length) break;
      networks.push(...batch);
      if (batch.length < 100) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    } catch {
      break;
    }
  }
  geckoNetworkCatalogCache.at = Date.now();
  geckoNetworkCatalogCache.networks = networks;
  return networks;
}

async function enrichMemeScanTargets(baseTargets = [], llamaChains = []) {
  const targets = new Map();
  const upsertTarget = (key, meta) => {
    if (!key) return;
    const existing = targets.get(key);
    if (!existing || meta.priority > existing.priority) targets.set(key, meta);
  };

  for (const target of baseTargets) {
    const key = target.networkId || (target.dexChainSlug ? `dex:${target.dexChainSlug}` : normalizeName(target.chainName));
    upsertTarget(key, target);
  }

  const llamaByNorm = new Map((llamaChains || []).map(chain => [normalizeName(chain.name), chain]));
  const catalog = await fetchGeckoNetworkCatalog();
  for (const net of catalog) {
    const networkId = net?.id;
    if (!networkId || MEME_MAJOR_GECKO_NETWORKS.has(networkId) || targets.has(networkId)) continue;
    const name = net?.attributes?.name || networkId;
    if (crossVerify.isMajorChainName(name)) continue;
    const llama = llamaByNorm.get(normalizeName(name));
    const tier = llama ? crossVerify.chainColdTier(llama.tvl) : "emerging";
    if (tier !== "cold" && tier !== "emerging") continue;
    upsertTarget(networkId, {
      networkId,
      dexChainSlug: resolveDexChainSlug(name) || networkId,
      chainName: name,
      tier,
      tvl: llama ? num(llama.tvl) : null,
      ageDays: null,
      priority: tier === "cold" ? 170 : 150
    });
  }

  for (const chain of llamaChains || []) {
    if (crossVerify.isMajorChainName(chain.name)) continue;
    const norm = normalizeName(chain.name);
    const networkId = chainWatch.resolveGeckoNetwork(chain.tokenSymbol, chain.name);
    const dexChainSlug = resolveDexChainSlug(chain.name, chain.tokenSymbol);
    const key = networkId || (dexChainSlug ? `dex:${dexChainSlug}` : `llama:${norm}`);
    if (!key || targets.has(key) || (networkId && targets.has(networkId))) continue;
    if (networkId && MEME_MAJOR_GECKO_NETWORKS.has(networkId)) continue;
    const tier = crossVerify.chainColdTier(chain.tvl);
    if (tier === "major") continue;
    upsertTarget(key, {
      networkId,
      dexChainSlug: dexChainSlug || networkId || null,
      chainName: chain.name,
      tier: tier === "cold" || tier === "emerging" ? tier : "emerging",
      tvl: num(chain.tvl),
      ageDays: null,
      priority: tier === "cold" ? 160 : tier === "emerging" ? 130 : 80
    });
  }

  return [...targets.values()].sort((a, b) => b.priority - a.priority);
}

function inferDexChainMeta(chainId, scanTargets, llamaChains = []) {
  return resolveDexChainDisplayMeta(chainId, llamaChains, scanTargets);
}

function resolveDexChainDisplayMeta(chainId, llamaChains = [], scanTargets = []) {
  const known = memeTargetByDexChain(scanTargets, chainId);
  if (known) {
    return {
      ...known,
      dexChainSlug: known.dexChainSlug || chainId,
      chainName: known.chainName || chainId,
      gasSymbol: known.gasSymbol || null
    };
  }

  const key = normalizeName(chainId);
  const label = DEXSCREENER_CHAIN_NAMES[key] || DEXSCREENER_CHAIN_NAMES[String(chainId || "").toLowerCase()];
  const llama = (llamaChains || []).find(chain => {
    const slug = resolveDexChainSlug(chain.name, chain.tokenSymbol);
    return (
      crossVerify.chainKeysMatch(chain.name, label || chainId) ||
      normalizeName(chain.tokenSymbol) === key ||
      normalizeName(slug) === key
    );
  });

  if (label || llama) {
    return {
      chainName: label || llama.name,
      dexChainSlug: chainId,
      networkId: chainWatch.resolveGeckoNetwork(llama?.tokenSymbol, label || llama?.name) || null,
      gasSymbol: llama?.tokenSymbol || null,
      tier: llama ? crossVerify.chainColdTier(llama.tvl) : crossVerify.isMajorChainName(label) ? "major" : "emerging",
      tvl: llama ? num(llama.tvl) : null,
      ageDays: null
    };
  }

  return {
    chainName: chainId,
    dexChainSlug: chainId,
    tier: "emerging",
    tvl: null,
    ageDays: null
  };
}

function memeTargetByDexChain(targets, chainId) {
  const key = normalizeName(chainId);
  return (
    (targets || []).find(
      target =>
        normalizeName(target.dexChainSlug) === key ||
        normalizeName(target.networkId) === key ||
        normalizeName(target.chainName) === key
    ) || null
  );
}

function geckoIncludedMap(included) {
  const map = new Map();
  for (const item of Array.isArray(included) ? included : []) {
    if (item?.id) map.set(item.id, item);
  }
  return map;
}

function geckoTokenForPool(pool, includedById) {
  const tokenId = pool?.relationships?.base_token?.data?.id;
  return tokenId ? includedById.get(tokenId) : null;
}

function buildGeckoTrendingSignal(pool, token, target) {
  const networkId = target?.networkId;
  const attrs = pool?.attributes || {};
  const tokenAttrs = token?.attributes || {};
  const volume24h = num(attrs.volume_usd?.h24);
  const priceChange24h = num(attrs.price_change_percentage?.h24);
  if (!tokenAttrs.address || !tokenAttrs.symbol) return null;
  if (volume24h < 100) return null;
  if (Math.abs(priceChange24h) < 1 && volume24h < 1_500) return null;

  const txns = attrs.transactions || {};
  const buys24h = num(txns.h24?.buys);
  const txns24h = num(txns.h24?.buys) + num(txns.h24?.sells);
  const volume = attrs.volume_usd || {};
  const volumeSurgePct = Math.max(
    paceSurgePct(volume24h, volume.h6, 4) ?? 0,
    paceSurgePct(volume24h, volume.h1, 24) ?? 0
  );
  const holderSurgePct = Math.max(
    paceSurgePct(buys24h, txns.h6?.buys, 4) ?? 0,
    paceSurgePct(buys24h, txns.h1?.buys, 24) ?? 0,
    paceSurgePct(txns24h, num(txns.h6?.buys) + num(txns.h6?.sells), 4) ?? 0
  );
  const surgeHits = memeSurgeHits(priceChange24h, volumeSurgePct, holderSurgePct);
  const poolAddress = attrs.address || String(pool?.id || "").split("_").pop();

  return finalizeMemeSignal(
    {
      tokenSymbol: tokenAttrs.symbol,
      tokenName: tokenAttrs.name || tokenAttrs.symbol,
      chain: networkId,
      chainName: target?.chainName || networkId,
      chainTier: target?.tier || null,
      chainTvl: target?.tvl ?? null,
      ageDays: target?.ageDays ?? null,
      contractAddress: tokenAttrs.address,
      pairAddress: poolAddress || null,
      marketCapUsd: num(attrs.market_cap_usd) || num(attrs.fdv_usd),
      fdvUsd: num(attrs.fdv_usd),
      volume24h,
      priceChange24h,
      holderSurgePct,
      volumeSurgePct,
      surgeHits: Math.max(surgeHits, 1),
      surgeTier: surgeHits >= 3 ? "triple" : surgeHits >= 2 ? "dual" : surgeHits >= 1 ? "mover" : "trending",
      buys24h,
      txns24h,
      dex: attrs.dex_id || null,
      sourceUrl: poolAddress ? `https://www.geckoterminal.com/${networkId}/pools/${poolAddress}` : "https://www.geckoterminal.com",
      source: "geckoterminal",
      detectedAt: new Date().toISOString(),
      trendingScore: Math.abs(priceChange24h) + Math.log10(Math.max(volume24h, 1))
    },
    target
  );
}

function buildGeckoMemeSignal(pool, token, target) {
  const networkId = target?.networkId;
  const attrs = pool?.attributes || {};
  const tokenAttrs = token?.attributes || {};
  const txns = attrs.transactions || {};
  const volume = attrs.volume_usd || {};
  const priceChange = attrs.price_change_percentage || {};
  const buys24h = num(txns.h24?.buys);
  const txns24h = num(txns.h24?.buys) + num(txns.h24?.sells);
  const volume24h = num(volume.h24);
  const priceChange24h = num(priceChange.h24);
  const volumeSurgePct = Math.max(
    paceSurgePct(volume24h, volume.h6, 4) ?? -Infinity,
    paceSurgePct(volume24h, volume.h1, 24) ?? -Infinity
  );
  const holderSurgePct = Math.max(
    paceSurgePct(buys24h, txns.h6?.buys, 4) ?? -Infinity,
    paceSurgePct(buys24h, txns.h1?.buys, 24) ?? -Infinity,
    paceSurgePct(txns24h, num(txns.h6?.buys) + num(txns.h6?.sells), 4) ?? -Infinity
  );
  const surgeHits = memeSurgeHits(priceChange24h, volumeSurgePct, holderSurgePct);
  const strongMover = memeStrongMover(priceChange24h, volume24h);
  if (surgeHits < 2 && !strongMover) return null;
  if (!tokenAttrs.address || !tokenAttrs.symbol) return null;

  const poolAddress = attrs.address || String(pool?.id || "").split("_").pop();
  const effectiveHits = surgeHits >= 2 ? surgeHits : 1;
  return finalizeMemeSignal(
    {
      tokenSymbol: tokenAttrs.symbol,
      tokenName: tokenAttrs.name || tokenAttrs.symbol,
      chain: networkId,
      chainName: target?.chainName || networkId,
      chainTier: target?.tier || null,
      chainTvl: target?.tvl ?? null,
      ageDays: target?.ageDays ?? null,
      contractAddress: tokenAttrs.address,
      pairAddress: poolAddress || null,
      marketCapUsd: num(attrs.market_cap_usd) || num(attrs.fdv_usd),
      fdvUsd: num(attrs.fdv_usd),
      volume24h,
      priceChange24h,
      holderSurgePct,
      volumeSurgePct,
      surgeHits: effectiveHits,
      surgeTier: effectiveHits >= 3 ? "triple" : effectiveHits >= 2 ? "dual" : "mover",
      buys24h,
      txns24h,
      dex: attrs.dex_id || null,
      sourceUrl: poolAddress ? `https://www.geckoterminal.com/${networkId}/pools/${poolAddress}` : "https://www.geckoterminal.com",
      source: "geckoterminal",
      detectedAt: new Date().toISOString()
    },
    target
  );
}

async function fetchDexScreenerDiscoveryFeed() {
  const fetchList = async (url, label) => {
    try {
      const data = await fetchJson(url, label, { timeoutMs: 8_000, retries: 0 });
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  };

  const [boostsTop, boostsLatest, profiles, takeovers, ads] = await Promise.all([
    fetchList("https://api.dexscreener.com/token-boosts/top/v1", "Dexscreener boosts top"),
    fetchList("https://api.dexscreener.com/token-boosts/latest/v1", "Dexscreener boosts latest"),
    fetchList("https://api.dexscreener.com/token-profiles/latest/v1", "Dexscreener profiles latest"),
    fetchList("https://api.dexscreener.com/community-takeovers/latest/v1", "Dexscreener takeovers"),
    fetchList("https://api.dexscreener.com/ads/latest/v1", "Dexscreener ads")
  ]);

  return { boostsTop, boostsLatest, profiles, takeovers, ads };
}

function collectDexScreenerChainCandidates(feed = {}, scanTargets = []) {
  const byChain = new Map();
  const upsert = (item, source, weight = 1) => {
    if (!item?.chainId || !item?.tokenAddress) return;
    const chainId = String(item.chainId);
    const key = `${chainId}:${item.tokenAddress}`.toLowerCase();
    if (!byChain.has(chainId)) {
      byChain.set(chainId, { chainId, tokens: new Map(), score: 0 });
    }
    const bucket = byChain.get(chainId);
    bucket.score += weight;
    if (!bucket.tokens.has(key)) {
      bucket.tokens.set(key, {
        chainId,
        tokenAddress: item.tokenAddress,
        url: item.url || null,
        source,
        boostAmount: num(item.totalAmount) || num(item.amount) || 0
      });
    }
  };

  for (const item of feed.boostsTop || []) upsert(item, "boosts-top", 4);
  for (const item of feed.boostsLatest || []) upsert(item, "boosts-latest", 3);
  for (const item of feed.profiles || []) upsert(item, "profiles", 2);
  for (const item of feed.takeovers || []) upsert(item, "takeovers", 2);
  for (const item of feed.ads || []) upsert(item, "ads", 1);

  for (const target of scanTargets || []) {
    const chainId = target.dexChainSlug || target.networkId;
    if (!chainId) continue;
    if (!byChain.has(chainId)) {
      byChain.set(chainId, { chainId, tokens: new Map(), score: 0 });
    }
    byChain.get(chainId).score += 1;
  }

  return [...byChain.values()]
    .map(bucket => ({
      chainId: bucket.chainId,
      score: bucket.score,
      tokens: [...bucket.tokens.values()].sort((a, b) => b.boostAmount - a.boostAmount)
    }))
    .sort((a, b) => b.score - a.score || b.tokens.length - a.tokens.length);
}

function pickDexChainScanWindow(chains) {
  return {
    chains,
    page: 1,
    pages: 1,
    fullScan: true
  };
}

async function fetchDexTokenPairsBatch(tokenAddresses = []) {
  const unique = [...new Set(tokenAddresses.filter(Boolean))];
  if (!unique.length) return [];
  const rows = [];
  for (let i = 0; i < unique.length; i += 30) {
    const batch = unique.slice(i, i + 30);
    try {
      const detail = await fetchJson(
        `https://api.dexscreener.com/latest/dex/tokens/${batch.map(addr => encodeURIComponent(addr)).join(",")}`,
        `Dexscreener tokens batch ${batch.length}`,
        { timeoutMs: 8_000, retries: 0 }
      );
      rows.push(...(Array.isArray(detail.pairs) ? detail.pairs : []));
    } catch {
      // skip batch
    }
  }
  return rows;
}

function pickDexChainHotPairs(pairs, chainId, chainMeta, { limit = 6 } = {}) {
  const chainKey = normalizeName(chainId);
  const ranked = (pairs || [])
    .filter(pair => normalizeName(pair.chainId) === chainKey && pair.baseToken?.address)
    .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24) || Math.abs(num(b.priceChange?.h24)) - Math.abs(num(a.priceChange?.h24)));

  const rows = [];
  const seen = new Set();
  for (const pair of ranked) {
    const key = `${pair.chainId}:${pair.baseToken.address}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const signal =
      buildMemeSignal(pair, null, chainMeta) ||
      buildDexTrendingSignal(pair, chainMeta, { minVolume: 50 });
    if (signal) rows.push(signal);
    if (rows.length >= limit) break;
  }
  return rows;
}

async function fetchDexChainHotMemes(chainBucket, chainMeta, { searchOnly = false } = {}) {
  const chainId = chainBucket.chainId;
  const rows = [];
  const seen = new Set();

  try {
    const search = await fetchJson(
      `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(chainId)}`,
      `Dexscreener chain search ${chainId}`,
      { timeoutMs: 5_000, retries: 0 }
    );
    for (const signal of pickDexChainHotPairs(search.pairs, chainId, chainMeta, { limit: 4 })) {
      const key = `${signal.chain}:${signal.contractAddress}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ ...signal, source: "dexscreener-chain" });
    }
  } catch {
    // search optional
  }

  if (searchOnly) {
    return rows;
  }

  const tokenCandidates = (chainBucket.tokens || []).slice(0, MEME_DEX_TOKENS_PER_CHAIN);
  if (tokenCandidates.length) {
    const pairs = await fetchDexTokenPairsBatch(tokenCandidates.map(item => item.tokenAddress));
    const chainPairs = pairs.filter(pair => normalizeName(pair.chainId) === normalizeName(chainId));
    for (const candidate of tokenCandidates) {
      const candidatePairs = chainPairs
        .filter(pair => pair.baseToken?.address?.toLowerCase() === candidate.tokenAddress.toLowerCase())
        .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24));
      for (const pair of candidatePairs.slice(0, 2)) {
        const signal =
          buildMemeSignal(pair, candidate, chainMeta) ||
          buildDexTrendingSignal(pair, chainMeta, { minVolume: 25 });
        if (!signal) continue;
        const key = `${signal.chain}:${signal.contractAddress}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ ...signal, source: "dexscreener-token" });
      }
    }
  }

  if (!rows.length && chainBucket.tokens?.length) {
    const pairs = await fetchDexTokenPairsBatch(chainBucket.tokens.slice(0, 3).map(item => item.tokenAddress));
    for (const signal of pickDexChainHotPairs(pairs, chainId, chainMeta, { limit: 2 })) {
      const key = `${signal.chain}:${signal.contractAddress}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ ...signal, source: "dexscreener-fallback" });
    }
  }

  return rows;
}

async function fetchDexScreenerChainMemeBoard(scanTargets = [], llamaChains = []) {
  const feed = await fetchDexScreenerDiscoveryFeed();
  const chainBuckets = collectDexScreenerChainCandidates(feed, scanTargets);
  const scanWindow = pickDexChainScanWindow(chainBuckets);
  const sourceCounts = {
    boostsTop: (feed.boostsTop || []).length,
    boostsLatest: (feed.boostsLatest || []).length,
    profiles: (feed.profiles || []).length,
    takeovers: (feed.takeovers || []).length,
    ads: (feed.ads || []).length,
    chainsDiscovered: chainBuckets.length,
    chainsScanned: scanWindow.chains.length,
    scanPage: 1,
    scanPages: 1,
    fullScan: true
  };

  const batches = await mapLimit(scanWindow.chains, MEME_DEX_SEARCH_CONCURRENCY, async bucket => {
    const chainMeta = resolveDexChainDisplayMeta(bucket.chainId, llamaChains, scanTargets);
    return fetchDexChainHotMemes(bucket, chainMeta, { searchOnly: scanWindow.fullScan });
  });

  return {
    rows: batches.flat().filter(Boolean),
    scanned: scanWindow.chains.reduce((sum, bucket) => sum + (bucket.tokens?.length || 0), 0) + scanWindow.chains.length,
    chainCount: chainBuckets.length,
    chainsScanned: scanWindow.chains.length,
    scanPage: scanWindow.page,
    scanPages: scanWindow.pages,
    sourceCounts
  };
}

function buildDexTrendingSignal(pair, chainMeta = null, { minVolume = 100 } = {}) {
  const priceChange24h = num(pair?.priceChange?.h24);
  const volume24h = pairTimeValue(pair, "volume", "h24");
  if (!pair?.baseToken?.address || !pair?.baseToken?.symbol) return null;
  if (volume24h < minVolume) return null;
  if (minVolume > 0 && Math.abs(priceChange24h) < 1 && volume24h < 1_500) return null;

  const txns24h = pairTimeValue(pair, "txns", "h24");
  const buys24h = num(pair?.txns?.h24?.buys);
  const volumeSurgePct = Math.max(
    paceSurgePct(volume24h, pairTimeValue(pair, "volume", "h6"), 4) ?? 0,
    paceSurgePct(volume24h, pairTimeValue(pair, "volume", "h1"), 24) ?? 0
  );
  const holderSurgePct = Math.max(
    paceSurgePct(buys24h, num(pair?.txns?.h6?.buys), 4) ?? 0,
    paceSurgePct(buys24h, num(pair?.txns?.h1?.buys), 24) ?? 0,
    paceSurgePct(txns24h, num(pair?.txns?.h6?.buys) + num(pair?.txns?.h6?.sells), 4) ?? 0
  );
  const surgeHits = memeSurgeHits(priceChange24h, volumeSurgePct, holderSurgePct);
  const chain = pair.chainId || "unknown";

  return finalizeMemeSignal(
    {
      tokenSymbol: pair.baseToken.symbol,
      tokenName: pair.baseToken.name || pair.baseToken.symbol,
      chain,
      chainName: chainMeta?.chainName || chain,
      chainTier: chainMeta?.tier || null,
      chainTvl: chainMeta?.tvl ?? null,
      ageDays: chainMeta?.ageDays ?? null,
      contractAddress: pair.baseToken.address,
      pairAddress: pair.pairAddress || null,
      marketCapUsd: num(pair.marketCap) || num(pair.fdv),
      fdvUsd: num(pair.fdv),
      volume24h,
      priceChange24h,
      holderSurgePct,
      volumeSurgePct,
      surgeHits: Math.max(surgeHits, 1),
      surgeTier: surgeHits >= 3 ? "triple" : surgeHits >= 2 ? "dual" : surgeHits >= 1 ? "mover" : "trending",
      buys24h,
      txns24h,
      dex: pair.dexId || null,
      sourceUrl: pair.url || "https://dexscreener.com",
      source: "dexscreener",
      detectedAt: new Date().toISOString(),
      trendingScore: Math.abs(priceChange24h) + Math.log10(Math.max(volume24h, 1))
    },
    chainMeta
  );
}

async function fetchDexSearchMemeSignals(scanUniverse = []) {
  const seen = new Set();
  const targets = [];
  for (const target of scanUniverse) {
    const slug = target.dexChainSlug || resolveDexChainSlug(target.chainName);
    const slugKey = normalizeName(slug);
    if (!slug || seen.has(slugKey)) continue;
    if (MEME_MAJOR_DEX_CHAINS.has(slugKey)) continue;
    seen.add(slugKey);
    targets.push({ ...target, dexChainSlug: slug });
    if (targets.length >= 100) break;
  }

  const batches = await mapLimit(targets, 5, async target => {
    const query = target.chainName || target.dexChainSlug;
    const chainId = target.dexChainSlug || target.networkId;
    try {
      const detail = await fetchJson(
        `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query)}`,
        `Dexscreener search meme ${query}`,
        { timeoutMs: 6_000, retries: 0 }
      );
      const pairs = (Array.isArray(detail.pairs) ? detail.pairs : [])
        .filter(pair => {
          const pairKey = normalizeName(pair.chainId);
          const targetKeys = [chainId, target.networkId, target.chainName]
            .filter(Boolean)
            .map(value => normalizeName(value));
          return targetKeys.some(key => pairKey === key || pairKey.includes(key) || key.includes(pairKey));
        })
        .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24));
      const rows = [];
      for (const pair of pairs.slice(0, 5)) {
        const signal =
          buildMemeSignal(pair, null, target) ||
          buildDexTrendingSignal(pair, target, { minVolume: 10 });
        if (signal) rows.push(signal);
      }
      if (!rows.length && pairs[0]) {
        const fallback = buildDexTrendingSignal(pairs[0], target, { minVolume: 0 });
        if (fallback) rows.push(fallback);
      }
      return rows;
    } catch {
      return [];
    }
  });
  return { rows: batches.flat(), scanned: targets.length };
}

async function fetchDexMemeSignalsForTargets(targets = []) {
  const dexTargets = (targets || []).filter(target => target.dexChainSlug);
  if (!dexTargets.length) return { rows: [], scanned: 0 };

  const diversifiedTargets = [];
  const seenChains = new Set();
  for (const target of dexTargets) {
    const chainKey = normalizeName(target.dexChainSlug);
    if (seenChains.has(chainKey)) continue;
    seenChains.add(chainKey);
    diversifiedTargets.push(target);
    if (diversifiedTargets.length >= 48) break;
  }

  let boosts = [];
  try {
    boosts = await fetchJson("https://api.dexscreener.com/token-boosts/latest/v1", "Dexscreener latest boosts", {
      timeoutMs: 8_000,
      retries: 0
    });
  } catch {
    boosts = [];
  }

  const rows = [];
  let scanned = 0;
  for (const target of diversifiedTargets) {
    const chainBoosts = (Array.isArray(boosts) ? boosts : [])
      .filter(item => item?.chainId === target.dexChainSlug && item?.tokenAddress)
      .slice(0, 8);
    scanned += chainBoosts.length;
    for (const boost of chainBoosts) {
      try {
        const detail = await fetchJson(
          `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(boost.tokenAddress)}`,
          `Dexscreener new-chain ${target.dexChainSlug}`,
          { timeoutMs: 4_000, retries: 0 }
        );
        const pairs = (Array.isArray(detail.pairs) ? detail.pairs : [])
          .filter(pair => pair.chainId === target.dexChainSlug && pair.baseToken?.address)
          .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24));
        for (const pair of pairs.slice(0, 3)) {
          const signal = buildMemeSignal(pair, boost, target);
          if (signal) {
            rows.push(signal);
            break;
          }
        }
      } catch {
        // skip boost
      }
    }
  }
  return { rows, scanned };
}

async function fetchDexGlobalMemeSignals(scanTargets = []) {
  let boosts = [];
  try {
    const [top, latest] = await Promise.all([
      fetchJson("https://api.dexscreener.com/token-boosts/top/v1", "Dexscreener top boosts", {
        timeoutMs: 6_000,
        retries: 0
      }),
      fetchJson("https://api.dexscreener.com/token-boosts/latest/v1", "Dexscreener latest boosts global", {
        timeoutMs: 6_000,
        retries: 0
      })
    ]);
    boosts = [...(Array.isArray(top) ? top : []), ...(Array.isArray(latest) ? latest : [])];
  } catch {
    return { rows: [], scanned: 0 };
  }

  const seen = new Set();
  const candidates = boosts
    .filter(item => item?.tokenAddress && item?.chainId)
    .filter(item => {
      const chainKey = normalizeName(item.chainId);
      if (MEME_MAJOR_DEX_CHAINS.has(chainKey)) return false;
      const key = `${item.chainId}:${item.tokenAddress}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 150);

  const rows = await mapLimit(candidates, 8, async boost => {
    const chainMeta = inferDexChainMeta(boost.chainId, scanTargets);
    if (!chainMeta) return null;
    try {
      const detail = await fetchJson(
        `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(boost.tokenAddress)}`,
        `Dexscreener global meme ${boost.chainId}`,
        { timeoutMs: 4_000, retries: 0 }
      );
      const pairs = (Array.isArray(detail.pairs) ? detail.pairs : [])
        .filter(pair => pair.chainId === boost.chainId && pair.baseToken?.address)
        .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24));
      for (const pair of pairs.slice(0, 3)) {
        const signal = buildMemeSignal(pair, boost, chainMeta);
        if (signal) return signal;
      }
    } catch {
      return null;
    }
    return null;
  });

  return { rows: rows.filter(Boolean), scanned: candidates.length };
}

function buildGeckoNetworkLookup(catalog = []) {
  const lookup = new Map();
  for (const net of catalog) {
    const id = net?.id;
    const name = net?.attributes?.name || id;
    if (!id) continue;
    lookup.set(normalizeName(id), id);
    if (name) lookup.set(normalizeName(name), id);
  }
  return lookup;
}

function hydrateMemeTargetNetworkIds(targets = [], catalog = []) {
  const lookup = buildGeckoNetworkLookup(catalog);
  return (targets || []).map(target => {
    if (target?.networkId) return target;
    const keys = [target.dexChainSlug, target.chainName, target.networkId]
      .filter(Boolean)
      .map(value => normalizeName(value));
    for (const key of keys) {
      const resolved = lookup.get(key) || chainWatch.resolveGeckoNetwork(null, target.chainName);
      if (resolved) return { ...target, networkId: resolved };
    }
    for (const key of keys) {
      if (key.length < 4) continue;
      for (const [norm, id] of lookup) {
        if (norm.includes(key) || key.includes(norm)) return { ...target, networkId: id };
      }
    }
    return target;
  });
}

async function fetchGeckoPoolsForNetwork(networkId, target, endpoint = "trending_pools", page = 1) {
  const cacheKey = `${networkId}:${endpoint}:p${page}`;
  const cached = geckoPoolsCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 10 * 60_000) {
    return cached.rows;
  }

  const url = `https://api.geckoterminal.com/api/v2/networks/${encodeURIComponent(networkId)}/${endpoint}?include=base_token&page=${page}`;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const data = await fetchJsonViaPowerShell(
        url,
        `GeckoTerminal ${endpoint} ${networkId} p${page}`,
        8_000
      );
      const includedById = geckoIncludedMap(data.included);
      const pools = Array.isArray(data.data) ? data.data : [];
      const rows = pools
        .map(pool => buildGeckoMemeSignal(pool, geckoTokenForPool(pool, includedById), target))
        .filter(Boolean);
      const trendingRows = pools
        .map(pool => buildGeckoTrendingSignal(pool, geckoTokenForPool(pool, includedById), target))
        .filter(Boolean)
        .sort((a, b) => num(b.trendingScore) - num(a.trendingScore))
        .slice(0, 3);
      const topVolumePool = [...pools].sort(
        (a, b) => num(b?.attributes?.volume_usd?.h24) - num(a?.attributes?.volume_usd?.h24)
      )[0];
      const topVolumeRow = topVolumePool
        ? buildGeckoTrendingSignal(topVolumePool, geckoTokenForPool(topVolumePool, includedById), target)
        : null;
      const merged = [...rows];
      const seen = new Set(rows.map(row => `${row.chain}:${row.contractAddress}`.toLowerCase()));
      for (const row of trendingRows) {
        const key = `${row.chain}:${row.contractAddress}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(row);
      }
      if (topVolumeRow) {
        const key = `${topVolumeRow.chain}:${topVolumeRow.contractAddress}`.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(topVolumeRow);
        }
      }
      geckoPoolsCache.set(cacheKey, { at: Date.now(), rows: merged });
      return merged;
    } catch (error) {
      lastError = error;
      const message = String(error?.message || "");
      if (message.includes("429") || message.includes("Too Many")) {
        await new Promise(resolve => setTimeout(resolve, 900 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  if (lastError) return [];
  return [];
}

async function fetchDexProfilesMemeSignals(scanUniverse = []) {
  const lists = await Promise.all([
    fetchJson("https://api.dexscreener.com/token-profiles/latest/v1", "Dexscreener profiles meme", {
      timeoutMs: 8_000,
      retries: 0
    }).catch(() => []),
    fetchJson("https://api.dexscreener.com/token-boosts/latest/v1", "Dexscreener latest boosts meme", {
      timeoutMs: 8_000,
      retries: 0
    }).catch(() => []),
    fetchJson("https://api.dexscreener.com/token-boosts/top/v1", "Dexscreener top boosts meme", {
      timeoutMs: 8_000,
      retries: 0
    }).catch(() => [])
  ]);

  const universeKeys = new Set(
    (scanUniverse || []).flatMap(target => [
      normalizeName(target.dexChainSlug),
      normalizeName(target.networkId),
      normalizeName(target.chainName)
    ]).filter(Boolean)
  );

  const seen = new Set();
  const candidates = [];
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      if (!item?.tokenAddress || !item?.chainId) continue;
      const chainKey = normalizeName(item.chainId);
      if (MEME_MAJOR_DEX_CHAINS.has(chainKey)) continue;
      const key = `${item.chainId}:${item.tokenAddress}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(item);
    }
  }

  const sorted = candidates
    .sort((a, b) => {
      const aHit = universeKeys.has(normalizeName(a.chainId)) ? 1 : 0;
      const bHit = universeKeys.has(normalizeName(b.chainId)) ? 1 : 0;
      return bHit - aHit;
    })
    .slice(0, MEME_DEX_PROFILE_LIMIT);

  const rows = await mapLimit(sorted, 12, async boost => {
    const chainMeta = memeTargetByDexChain(scanUniverse, boost.chainId) || inferDexChainMeta(boost.chainId, scanUniverse);
    if (!chainMeta) return null;
    try {
      const detail = await fetchJson(
        `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(boost.tokenAddress)}`,
        `Dexscreener profile meme ${boost.chainId}`,
        { timeoutMs: 4_000, retries: 0 }
      );
      const pairs = (Array.isArray(detail.pairs) ? detail.pairs : [])
        .filter(pair => pair.chainId === boost.chainId && pair.baseToken?.address)
        .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24));
      for (const pair of pairs.slice(0, 4)) {
        const signal = buildMemeSignal(pair, boost, chainMeta);
        if (signal) return signal;
      }
    } catch {
      return null;
    }
    return null;
  });

  return { rows: rows.filter(Boolean), scanned: sorted.length };
}

async function fetchDexCommunityMemeSignals(scanUniverse = []) {
  const lists = await Promise.all([
    fetchJson("https://api.dexscreener.com/community-takeovers/latest/v1", "Dexscreener takeovers meme", {
      timeoutMs: 8_000,
      retries: 0
    }).catch(() => []),
    fetchJson("https://api.dexscreener.com/ads/latest/v1", "Dexscreener ads meme", {
      timeoutMs: 8_000,
      retries: 0
    }).catch(() => [])
  ]);

  const seen = new Set();
  const candidates = [];
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      const parsed = parseDexScreenerBoostUrl(item?.url);
      if (!parsed?.chainId || !parsed?.tokenAddress) continue;
      const chainKey = normalizeName(parsed.chainId);
      if (MEME_MAJOR_DEX_CHAINS.has(chainKey)) continue;
      const key = `${parsed.chainId}:${parsed.tokenAddress}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ ...parsed, url: item.url });
    }
  }

  const rows = await mapLimit(candidates.slice(0, 120), 10, async boost => {
    const chainMeta = memeTargetByDexChain(scanUniverse, boost.chainId) || inferDexChainMeta(boost.chainId, scanUniverse);
    if (!chainMeta) return null;
    try {
      const detail = await fetchJson(
        `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(boost.tokenAddress)}`,
        `Dexscreener community meme ${boost.chainId}`,
        { timeoutMs: 4_000, retries: 0 }
      );
      const pairs = (Array.isArray(detail.pairs) ? detail.pairs : [])
        .filter(pair => pair.chainId === boost.chainId && pair.baseToken?.address)
        .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24));
      for (const pair of pairs.slice(0, 3)) {
        const signal = buildMemeSignal(pair, boost, chainMeta);
        if (signal) return signal;
      }
    } catch {
      return null;
    }
    return null;
  });

  return { rows: rows.filter(Boolean), scanned: candidates.length };
}

async function fetchGeckoMemeSignals(scanUniverse = []) {
  const catalog = await fetchGeckoNetworkCatalog();
  const hydrated = hydrateMemeTargetNetworkIds(scanUniverse, catalog);
  const targetByNetwork = new Map();
  for (const target of hydrated) {
    if (!target.networkId || MEME_MAJOR_GECKO_NETWORKS.has(target.networkId)) continue;
    if (!targetByNetwork.has(target.networkId)) targetByNetwork.set(target.networkId, target);
  }

  const orderedIds = diversifyGeckoNetworkOrder(
    [...targetByNetwork.keys()].sort(
      (a, b) => num(targetByNetwork.get(b)?.priority) - num(targetByNetwork.get(a)?.priority)
    ),
    targetByNetwork
  );
  const windowSize = MEME_GECKO_SCAN_LIMIT;
  const windowOffset =
    Math.floor(Date.now() / cache.memeMonitorTtlMs) %
    Math.max(1, Math.ceil(orderedIds.length / windowSize));
  const networkIds = orderedIds.slice(
    windowOffset * windowSize,
    windowOffset * windowSize + windowSize
  );

  const rows = [];
  let scanned = 0;
  const batchSize = 1;
  for (let offset = 0; offset < networkIds.length; offset += batchSize) {
    const chunk = networkIds.slice(offset, offset + batchSize);
    const batches = await mapLimit(chunk, chunk.length, async networkId => {
      const target = targetByNetwork.get(networkId);
      const [trendingP1, freshP1] = await Promise.all([
        fetchGeckoPoolsForNetwork(networkId, target, "trending_pools", 1),
        fetchGeckoPoolsForNetwork(networkId, target, "new_pools", 1)
      ]);
      const merged = [...trendingP1, ...freshP1];
      return { rows: merged, scanned: merged.length };
    });
    rows.push(...batches.flatMap(batch => batch.rows));
    scanned += batches.reduce((sum, batch) => sum + batch.scanned, 0);
    if (offset + batchSize < networkIds.length) {
      await new Promise(resolve => setTimeout(resolve, 1_600));
    }
  }
  return { rows, scanned, targets: hydrated, networkCount: networkIds.length, scanWindow: windowOffset };
}

async function fetchMemeMonitor({ force = false } = {}) {
  if (!force && cache.memeMonitor && Date.now() - cache.memeMonitorAt < cache.memeMonitorTtlMs) {
    return cache.memeMonitor;
  }
  if (memeMonitorRefreshing) {
    if (cache.memeMonitor) return cache.memeMonitor;
    for (let i = 0; i < 180; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (!memeMonitorRefreshing && cache.memeMonitor) return cache.memeMonitor;
    }
    return cache.memeMonitor;
  }

  memeMonitorRefreshing = true;
  const startedAt = Date.now();
  try {
    const newChains = cache.dashboard?.newChains || [];
    const llamaChains = await resolveLlamaChainsForMeme();
    const upcomingChains = cache.aux?.chainlist?.incubatingMainnets || [];
    const baseTargets = buildMemeScanTargets({ newChains, llamaChains, upcomingChains });
    const scanUniverse = await enrichMemeScanTargets(baseTargets, llamaChains);

    let rows = [];
    let scanned = 0;
    let sourceCounts = {};
    let chainCount = 0;
    let chainsScanned = 0;
    const sourceLabel = "DexScreener 路 鍏摼鐑棬 Meme";

    try {
      const dexBoard = await fetchDexScreenerChainMemeBoard(scanUniverse, llamaChains);
      rows = dexBoard.rows;
      scanned = dexBoard.scanned;
      chainCount = dexBoard.chainCount;
      chainsScanned = dexBoard.chainsScanned;
      sourceCounts = dexBoard.sourceCounts || {};
    } catch {
      rows = [];
    }

    let items = uniqueMemeSignals(rows, { sortByVolume: true });

    if (!items.length) {
      try {
        const feed = await fetchDexScreenerDiscoveryFeed();
        const candidates = [
          ...(feed.boostsTop || []),
          ...(feed.boostsLatest || []),
          ...(feed.profiles || [])
        ]
          .filter(item => item?.tokenAddress && item?.chainId)
          .slice(0, 120);
        scanned = candidates.length;
        const pairs = await fetchDexTokenPairsBatch(candidates.map(item => item.tokenAddress));
        rows = [];
        for (const candidate of candidates) {
          const chainMeta = resolveDexChainDisplayMeta(candidate.chainId, llamaChains, scanUniverse);
          const candidatePairs = pairs
            .filter(
              pair =>
                normalizeName(pair.chainId) === normalizeName(candidate.chainId) &&
                pair.baseToken?.address?.toLowerCase() === candidate.tokenAddress.toLowerCase()
            )
            .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24));
          for (const pair of candidatePairs.slice(0, 2)) {
            const signal =
              buildMemeSignal(pair, candidate, chainMeta) ||
              buildDexTrendingSignal(pair, chainMeta, { minVolume: 0 });
            if (signal) {
              rows.push({ ...signal, source: "dexscreener-fallback" });
              break;
            }
          }
        }
        items = uniqueMemeSignals(rows, { sortByVolume: true });
      } catch {
        items = [];
      }
    }

    const uniqueChains = new Set(items.map(item => normalizeName(item.chainName || item.chain))).size;
    const rawUniqueChains = new Set(
      rows.filter(Boolean).filter(shouldKeepMemeSignal).map(item => normalizeName(item.chainName || item.chain))
    ).size;

    cache.memeMonitor = {
      generatedAt: new Date().toISOString(),
      items,
      meta: {
        scanned,
        count: items.length,
        uniqueChains,
        rawUniqueChains,
        rawSignals: rows.length,
        sourceCounts,
        source: sourceLabel,
        focus: "dexscreener-chains",
        philosophy: "鍐烽棬 meme 路 浠?<$20M 甯傚€?路 鏃犵ǔ瀹氬竵/Gas",
        scannedChains: chainCount || chainsScanned,
        programmableChains: llamaChains.length,
        universeTargets: scanUniverse.length,
        dexScanDepth: chainsScanned,
        dexChainCount: chainCount,
        dexChainsScanned: chainsScanned,
        dexFullScan: true,
        dexScanPage: 1,
        dexScanPages: 1,
        scanDurationMs: Date.now() - startedAt,
        dexProfileDepth: sourceCounts.profiles || 0,
        dexBoostDepth: (sourceCounts.boostsTop || 0) + (sourceCounts.boostsLatest || 0),
        llamaChains: llamaChains.length,
        newMainnetChains: scanUniverse.filter(target => target.tier === "new").length,
        coldChains: scanUniverse.filter(target => target.tier === "cold").length,
        rule: "甯傚€?< $2000涓?路 鎺掗櫎绋冲畾甯佷笌鍏摼 Gas",
        maxMarketCapUsd: chainWatch.MEME_COLD_MAX_MARKET_CAP_USD,
        displayLimit: MEME_DISPLAY_LIMIT,
        maxPerChain: MEME_MAX_PER_CHAIN
      }
    };
    cache.memeMonitorAt = Date.now();
    await saveDiskCache();
    console.log(
      `Meme monitor refreshed 路 chains=${chainsScanned}/${chainCount} items=${items.length} ms=${Date.now() - startedAt}`
    );
    notePushContentUpdate("meme");
    return cache.memeMonitor;
  } catch (error) {
    console.error("Meme monitor refresh failed:", error.message);
    return cache.memeMonitor;
  } finally {
    memeMonitorRefreshing = false;
  }
}

async function fetchYieldPoolsForAnomaly() {
  try {
    if (cache.yields && Date.now() - cache.yieldsAt < cache.yieldsTtlMs) {
      return cache.yields;
    }
    const json = await fetchJson("https://yields.llama.fi/pools", "DefiLlama yields anomaly", {
      timeoutMs: 30_000,
      retries: 0
    });
    const pools = Array.isArray(json.data) ? json.data : [];
    cache.yields = pools;
    cache.yieldsAt = Date.now();
    return pools;
  } catch {
    return cache.yields || [];
  }
}

async function enrichColdChainDexChanges(dexSurgeProtocols, llamaChains, { limit = 12 } = {}) {
  const byChain = new Map();
  for (const item of dexSurgeProtocols || []) {
    for (const chainName of item.chains || []) {
      if (!chainName || /multi.?chain/i.test(chainName)) continue;
      const key = normalizeName(chainName);
      if (byChain.has(key)) continue;
      const meta = (llamaChains || []).find(chain => crossVerify.chainKeysMatch(chain.name, chainName));
      const tvl = num(meta?.tvl);
      // Prefer non-major / colder chains for chain-level DEX confirmation.
      if (tvl > 2_000_000_000) continue;
      byChain.set(key, chainName);
      if (byChain.size >= limit) break;
    }
    if (byChain.size >= limit) break;
  }

  const names = [...byChain.values()];
  if (!names.length) return [];
  return mapLimit(names, 4, async chainName => {
    try {
      const json = await fetchJson(
        `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`,
        `anomaly DEX ${chainName}`,
        { timeoutMs: 10_000, retries: 0 }
      );
      return {
        chainName,
        change1dPct: num(json.change_1d),
        volume24h: num(json.total24h),
        sourceUrl: `https://defillama.com/chain/${encodeURIComponent(chainName)}`
      };
    } catch {
      return null;
    }
  }).then(rows => rows.filter(Boolean));
}

function chainMetaByName(llamaChains = []) {
  return new Map((llamaChains || []).map(chain => [normalizeName(chain.name), chain]));
}

function buildBridgeFlowRows(protocolItems = [], llamaChains = []) {
  const metaByName = chainMetaByName(llamaChains);
  const byChain = new Map();
  for (const item of protocolItems || []) {
    const categoryText = `${item.category || ""} ${item.name || ""}`.toLowerCase();
    if (!/bridge|cross.?chain|canonical|interoperability/.test(categoryText)) continue;
    const chains = Array.isArray(item.chains) && item.chains.length ? item.chains : [item.chain].filter(Boolean);
    const change1dPct = Number.isFinite(Number(item.change_1d ?? item.change1d)) ? num(item.change_1d ?? item.change1d) : null;
    const valueUsd = num(item.tvl);
    for (const chainName of chains) {
      if (!chainName || /multi.?chain/i.test(chainName)) continue;
      const key = normalizeName(chainName);
      const meta = metaByName.get(key);
      const existing = byChain.get(key);
      if (existing && num(existing.valueUsd) >= valueUsd) continue;
      const isSurge = change1dPct != null && change1dPct >= flowMonitor.SURGE_THRESHOLD_PCT;
      byChain.set(key, {
        chainName: meta?.name || chainName,
        chainSymbol: meta?.tokenSymbol || chainName,
        chainId: meta?.chainId || null,
        chainTvl: num(meta?.tvl),
        coldTier: num(meta?.tvl) < 500_000_000 ? "cold" : "major",
        metric: "Bridge Inflow",
        signalKind: "bridge",
        entityName: item.name,
        change1dPct,
        displayLabel: change1dPct == null ? "跨链桥" : null,
        valueUsd,
        eventCount: null,
        eventNames: ["bridge-protocol-monitor"],
        source: "defillama-protocols",
        sourceUrl: item.url || `https://defillama.com/protocol/${encodeURIComponent(item.slug || item.name || "")}`,
        detectedAt: new Date().toISOString(),
        push: isSurge,
        severity: isSurge ? "high" : "watch"
      });
    }
  }
  return [...byChain.values()].sort(compareFlowRows).slice(0, 160);
}



async function fetchLiveFlowMonitorRows(protocolItems = [], llamaChains = []) {
  const cached = cache.flowMonitor?.liveRows || [];
  const liveAt = cache.flowMonitor?.liveAt || 0;
  const ttl = cache.flowMonitor?.liveTtlMs || LIGHT_REFRESH_MS;
  if (cached.length && Date.now() - liveAt < ttl) return cached;
  const bridgeRows = buildBridgeFlowRows(protocolItems, llamaChains);
  const rows = bridgeRows.sort(compareFlowRows);
  cache.flowMonitor.liveRows = rows;
  cache.flowMonitor.liveAt = Date.now();
  return rows;
}

async function buildAnomalySnapshot(llamaChains) {
  const eventFlowRows = flowMonitor.buildFlowAnomalyRows({
    bridgeEvents: cache.flowMonitor?.bridgeEvents || [],
    lpEvents: [],
    baselines: cache.flowMonitor?.baselines || {},
    llamaChains
  });
  const [protocolItems, histSurges, yieldPools] = await Promise.all([
    fetchProtocolSurgeCandidates(),
    crossVerify.fetchHistSurgeChecks(llamaChains, CORE_CHAINS, { limit: 48 }),
    fetchYieldPoolsForAnomaly()
  ]);
  const dexSurgeProtocols = cache.aux?.dexs?.surgeProtocols || [];
  const feesSurgeProtocols = cache.aux?.fees?.surgeProtocols || [];
  const volumeByChain = cache.aux?.dexs?.volumeByChain || null;
  const [chainDexChanges, liveFlowRows] = await Promise.all([
    enrichColdChainDexChanges(dexSurgeProtocols, llamaChains, { limit: 12 }),
    fetchLiveFlowMonitorRows(protocolItems, llamaChains)
  ]);
  const flowRows = [...eventFlowRows, ...liveFlowRows];

  const fundRows = crossVerify
    .detectFundAnomalies({
        llamaChains,
        protocolItems,
        dexSurgeProtocols,
        feesSurgeProtocols,
        histSurges: histSurges.items || [],
        yieldPools,
        volumeByChain,
        chainDexChanges
      })
    .map(item => crossVerify.normalizeAnomalyDisplay(item));
  const eventRows = flowRows.map(item => crossVerify.normalizeAnomalyDisplay(item));
  const items = crossVerify.sortAnomalyRows([...fundRows, ...eventRows]);
  const pushFeed = crossVerify.buildAnomalyPushFeed(items);
  const dualCount = items.filter(item => item.signalKind === "dual").length;
  const verification = crossVerify.verifyAnomalyPanel({
    anomalies: items,
    dexs: cache.aux?.dexs || null,
    fees: cache.aux?.fees || null,
    protocolsSource: crossVerify.sourceResult(
      "llama-protocols",
      protocolItems.length >= 0,
      `${protocolItems.length} protocol surge candidates`
    ),
    histSurgesSource: histSurges.source,
    yieldsSource: crossVerify.sourceResult(
      "llama-yields",
      yieldPools.length > 0,
      `${yieldPools.length} yield pools scanned`
    )
  });
  return {
    items,
    pushFeed,
    verification,
    histSurges,
    scannedAt: new Date().toISOString(),
    protocolCandidates: protocolItems.length,
    dexCandidates: dexSurgeProtocols.length,
    feesCandidates: feesSurgeProtocols.length,
    bridgeFlowCandidates: flowRows.filter(item => item.signalKind === "bridge").length,
    dualCount,
    scannedChains: (llamaChains || []).length,
    philosophy: "per-chain bridge listeners with isolated bridge/dex/meme modules"
  };
}

let anomalyRefreshing = false;
let memeMonitorRefreshing = false;
async function refreshAnomalyMonitor(llamaChains) {
  if (cache.anomalies && (cache.anomalies.items || []).length && Date.now() - cache.anomalyAt < cache.anomalyTtlMs) {
    return cache.anomalies;
  }
  if (anomalyRefreshing) {
    for (let i = 0; i < 90; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (cache.anomalies && (cache.anomalies.items || []).length) return cache.anomalies;
      if (!anomalyRefreshing) break;
    }
    if (anomalyRefreshing) return cache.anomalies;
  }
  anomalyRefreshing = true;
  try {
    let chains = llamaChains;
    if (!chains?.length) {
      try {
        const llamaRaw = await fetchJson("https://api.llama.fi/v2/chains", "DefiLlama chains", {
          timeoutMs: 15_000,
          retries: 1
        });
        chains = Array.isArray(llamaRaw) ? llamaRaw : [];
      } catch {
        chains = [];
      }
    }
    const snapshot = await buildAnomalySnapshot(chains);
    snapshot.items = gateAnomalyList(snapshot.items, snapshot.verification);
    cache.anomalies = snapshot;
    cache.anomalyAt = Date.now();
    if (cache.dashboard) {
      cache.dashboard = {
        ...cache.dashboard,
        anomalies: gateAnomalyList(snapshot.items, snapshot.verification),
        anomalyPushFeed: gateList(snapshot.pushFeed || [], snapshot.verification),
        anomalyMeta: {
          scannedAt: snapshot.scannedAt,
          count: snapshot.items.length,
          dualCount: snapshot.dualCount || 0,
          bridgeFlowCandidates: snapshot.bridgeFlowCandidates || 0,
          lpFlowCandidates: snapshot.lpFlowCandidates || 0,
          flowNetworks: snapshot.flowNetworks || 0,
          flowScannedNetworks: snapshot.flowScannedNetworks || 0,
          scannedChains: snapshot.scannedChains || 0,
          ready: panelReady(snapshot.verification),
          verifiedSources: snapshot.verification.okCount,
          philosophy: snapshot.philosophy
        },
        panels: {
          ...cache.dashboard.panels,
          anomaly: panelMeta(snapshot.verification)
        },
        metrics: {
          ...cache.dashboard.metrics,
          anomalyCount: gateAnomalyList(snapshot.items, snapshot.verification).length,
          topAnomalyHeadline: gateAnomalyList(snapshot.items, snapshot.verification)[0]?.headline || null
        }
      };
      cache.at = Date.now();
      await saveDiskCache();
    }
    console.log(
      `Anomaly monitor refreshed 路 alerts=${snapshot.items.length} dual=${snapshot.dualCount || 0} chains=${snapshot.scannedChains || 0}`
    );
    notePushContentUpdate("anomaly");
    return snapshot;
  } catch (error) {
    console.error("Anomaly refresh failed:", error.message);
    return cache.anomalies;
  } finally {
    anomalyRefreshing = false;
  }
}

function scheduleAnomalyRefresh() {
  setTimeout(() => {
    refreshAnomalyMonitor().catch(() => {});
  }, 80);
}

let lightMetricsRefreshing = false;
async function refreshLightMetrics() {
  if (!cache.dashboard || lightMetricsRefreshing) return;
  lightMetricsRefreshing = true;
  try {
    cache.dashboard = await ensureDashboardInflowMetrics(cache.dashboard);
  } catch (error) {
    console.error("Light metrics refresh failed:", error.message);
  } finally {
    lightMetricsRefreshing = false;
  }
}

function scheduleLightMetricsRefresh() {
  setTimeout(() => {
    refreshLightMetrics().catch(() => {});
  }, 30);
}

let upcomingRefreshing = false;
async function refreshUpcomingBoard({ force = false } = {}) {
  if (
    !force &&
    cache.upcomingBoard &&
    (cache.upcomingBoard.items || []).length &&
    Date.now() - cache.upcomingBoardAt < cache.upcomingBoardTtlMs
  ) {
    return cache.upcomingBoard;
  }
  if (upcomingRefreshing) return cache.upcomingBoard;
  upcomingRefreshing = true;
  try {
    if (!cache.aux?.chainlist || Date.now() - cache.auxAt >= cache.auxTtlMs) {
      await refreshAuxSources();
    }

    let llamaChains = [];
    try {
      const llamaRaw = await fetchJson("https://api.llama.fi/v2/chains", "DefiLlama chains", {
        timeoutMs: 15_000,
        retries: 1
      });
      llamaChains = Array.isArray(llamaRaw) ? llamaRaw : [];
    } catch {
      llamaChains = [];
    }

    const liveSlugs = new Set((cache.aux?.l2beat?.items || []).map(item => item.slug).filter(Boolean));
    const scanStale =
      force ||
      !cache.aux?.l2beatUpcomingScan ||
      Date.now() - cache.upcomingBoardAt >= cache.upcomingBoardTtlMs;
    if (scanStale) {
      const l2beatUpcomingScan = await crossVerify.scanL2BeatUpcomingConfigs(liveSlugs, { slugBudget: 96 });
      cache.aux = serializeAux({ ...(cache.aux || {}), l2beatUpcomingScan });
      cache.auxAt = Date.now();
    }

    const chainlistHydrated = hydrateChainlist(cache.aux?.chainlist);
    const items = crossVerify.discoverUpcomingMainnets({
      chainlist: chainlistHydrated,
      llamaChains,
      configScan: cache.aux?.l2beatUpcomingScan || null,
      l2beatLiveSlugs: liveSlugs
    });
    const verification = crossVerify.verifyUpcomingPanel({
      upcomingMainnets: items,
      configScan: cache.aux?.l2beatUpcomingScan || null,
      chainlist: chainlistHydrated,
      l2beat: cache.aux?.l2beat,
      llamaChainsSource: crossVerify.sourceResult("llama-chains", true, `${llamaChains.length} chains`)
    });

    cache.upcomingBoard = {
      items,
      verification,
      scannedAt: new Date().toISOString(),
      nextScanAt: new Date(Date.now() + cache.upcomingBoardTtlMs).toISOString(),
      datedCount: items.filter(item => item.launchDate).length,
      incubatingCount: items.filter(item => item.segment === "incubating").length
    };
    cache.upcomingBoardAt = Date.now();
    await saveDiskCache();

    if (cache.dashboard) {
      const gated = gateList(items, verification);
      cache.dashboard = {
        ...cache.dashboard,
        upcomingMainnets: gated,
        panels: { ...cache.dashboard.panels, upcoming: panelMeta(verification) },
        metrics: {
          ...cache.dashboard.metrics,
          upcomingMainnets: gated.length
        }
      };
      cache.at = Date.now();
      await saveDiskCache();
    }

    scheduleBackgroundRefresh(false);
    console.log(
      `Upcoming board refreshed 路 total=${items.length} dated=${cache.upcomingBoard.datedCount} incubating=${cache.upcomingBoard.incubatingCount}`
    );
    notePushContentUpdate("upcoming");
    return cache.upcomingBoard;
  } catch (error) {
    console.error("Upcoming board refresh failed:", error.message);
    return cache.upcomingBoard;
  } finally {
    upcomingRefreshing = false;
  }
}

function scheduleUpcomingRefresh(force = false) {
  setTimeout(() => {
    refreshUpcomingBoard({ force }).catch(() => {});
  }, force ? 50 : 300);
}

async function fetchTopProtocols() {
  try {
    const json = await fetchJson("https://api.llama.fi/protocols", "DefiLlama protocols", {
      timeoutMs: 20_000,
      retries: 1
    });
    const items = Array.isArray(json)
      ? json
          .filter(item => num(item.tvl) > 0)
          .sort((a, b) => num(b.tvl) - num(a.tvl))
          .slice(0, 20)
          .map(item => ({
            name: item.name,
            symbol: item.symbol && item.symbol !== "-" ? item.symbol : "",
            category: item.category || "",
            chain: Array.isArray(item.chains) ? item.chains[0] || "" : "",
            chains: Array.isArray(item.chains) ? item.chains.slice(0, 4) : [],
            tvl: num(item.tvl),
            change1d: pctNum(item.change_1d),
            change7d: pctNum(item.change_7d),
            url: item.url || `https://defillama.com/protocol/${item.slug || ""}`,
            source: "defillama",
            sourceUrl: `https://defillama.com/protocol/${item.slug || ""}`
          }))
      : [];
    return { ok: true, items, error: null };
  } catch (error) {
    return { ok: false, items: [], error: error.message };
  }
}

async function fetchStablecoinChains() {
  try {
    const json = await fetchJson("https://stablecoins.llama.fi/stablecoinchains", "DefiLlama stablecoins", {
      timeoutMs: 15_000,
      retries: 1
    });
    const items = Array.isArray(json)
      ? json
          .map(item => ({
            name: item.name,
            circulatingUsd: num(item.totalCirculatingUSD && item.totalCirculatingUSD.peggedUSD),
            change1d: null,
            source: "stablecoins",
            sourceUrl: "https://defillama.com/stablecoins/chains"
          }))
          .filter(item => item.circulatingUsd > 0)
          .sort((a, b) => b.circulatingUsd - a.circulatingUsd)
          .slice(0, 20)
      : [];
    return { ok: true, items, error: null };
  } catch (error) {
    return { ok: false, items: [], error: error.message };
  }
}

async function fetchDexChainSnapshot(chainName) {
  const cacheKey = normalizeName(chainName);
  const cached = cache.dexInflowCache.get(cacheKey);
  if (cached && Date.now() - cached.at < cache.inflowCacheTtlMs) {
    return { volume24h: cached.volume24h, change1d: cached.change1d };
  }

  const urls = [
    `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}`,
    `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`
  ];
  for (const url of urls) {
    try {
      const json = await fetchJson(url, `DEX chain ${chainName}`, { timeoutMs: 12_000, retries: 1 });
      const metrics = crossVerify.parseDexOverviewMetrics(json);
      if (metrics.change1d != null || metrics.volume24h != null) {
        cache.dexInflowCache.set(cacheKey, { at: Date.now(), ...metrics });
        return metrics;
      }
    } catch {
      // try next endpoint shape
    }
  }
  return { volume24h: null, change1d: null };
}

async function fetchStablecoinChainSnapshot(chainName) {
  const cacheKey = normalizeName(chainName);
  const cached = cache.stableInflowCache.get(cacheKey);
  if (cached && Date.now() - cached.at < cache.inflowCacheTtlMs) {
    return { change1d: cached.change1d, circulatingUsd: cached.circulatingUsd };
  }

  try {
    const history = await fetchJson(
      `https://stablecoins.llama.fi/stablecoincharts/${encodeURIComponent(chainName)}`,
      `Stable chart ${chainName}`,
      { timeoutMs: 12_000, retries: 1 }
    );
    const metrics = crossVerify.parseStablecoinChartChange(history);
    if (metrics.change1d != null || metrics.circulatingUsd != null) {
      cache.stableInflowCache.set(cacheKey, { at: Date.now(), ...metrics });
      return metrics;
    }
  } catch {
    // fall through
  }
  return { change1d: null, circulatingUsd: null };
}

async function enrichDexTopChains(items, { limit = 8 } = {}) {
  const targets = (items || []).slice(0, limit);
  return targets.map(item => ({
    ...item,
    volume24h: num(item.volume24h),
    change1d: item.change1d ?? null
  }));
}

async function enrichStablecoinChains(items, { limit = 6 } = {}) {
  const targets = (items || []).slice(0, limit);
  if (!targets.length) return items || [];
  const snapshots = await mapLimit(targets, 4, async item => {
    const snap = await fetchStablecoinChainSnapshot(item.name);
    return { key: normalizeName(item.name), ...snap };
  });
  const byKey = new Map(snapshots.map(snap => [snap.key, snap]));
  return (items || []).map(item => {
    const snap = byKey.get(normalizeName(item.name));
    if (!snap) return item;
    return {
      ...item,
      circulatingUsd:
        snap.circulatingUsd != null && snap.circulatingUsd > 0
          ? snap.circulatingUsd
          : item.circulatingUsd,
      change1d: snap.change1d ?? item.change1d ?? null
    };
  });
}

async function fetchYieldPools() {
  if (cache.yields && Date.now() - cache.yieldsAt < cache.yieldsTtlMs) {
    return { ok: true, pools: cache.yields, total: cache.yields.length, cached: true, error: null };
  }

  try {
    const json = await fetchJson("https://yields.llama.fi/pools", "DefiLlama yields", {
      timeoutMs: 40_000,
      retries: 0
    });
    const data = Array.isArray(json.data) ? json.data : [];
    const pools = data
      .filter(item => !item.stablecoin)
      .filter(item => num(item.tvlUsd) >= 5_000 && num(item.tvlUsd) <= 400_000)
      .filter(item => num(item.volumeUsd1d) >= 2_000)
      .filter(item => num(item.apy) > 5 && num(item.apy) < 50_000)
      .sort((a, b) => num(b.volumeUsd1d) - num(a.volumeUsd1d))
      .slice(0, 30)
      .map(item => {
        const mapped = {
          id: item.pool,
          chain: item.chain,
          chainSymbol: item.chain,
          chainLabel: item.chain,
          name: `${item.symbol} 路 ${item.project}`,
          address: Array.isArray(item.underlyingTokens) ? item.underlyingTokens[0] || "" : "",
          createdAt: null,
          age: "live",
          reserveUsd: num(item.tvlUsd),
          volumeH1: num(item.volumeUsd1d),
          volumeM5: 0,
          priceChangeH1: num(item.apyPct1D),
          buysH1: 0,
          sellsH1: 0,
          buyersH1: 0,
          sellersH1: 0,
          apy: num(item.apy),
          dex: item.project,
          source: "yields",
          sourceLabel: "DefiLlama Yields",
          sourceUrl: `https://defillama.com/yields?pool=${encodeURIComponent(item.pool)}`
        };
        mapped.signal = poolSignal(mapped);
        return mapped;
      });

    cache.yields = pools;
    cache.yieldsAt = Date.now();
    return { ok: true, pools, total: data.length, cached: false, error: null };
  } catch (error) {
    if (cache.yields) {
      return { ok: true, pools: cache.yields, total: cache.yields.length, cached: true, error: error.message };
    }
    return { ok: false, pools: [], total: 0, cached: false, error: error.message };
  }
}

function protocolsAsPools(protocols) {
  return protocols.slice(0, 16).map(item => {
    const mapped = {
      id: `protocol-${item.name}`,
      chain: item.chain || (item.chains && item.chains[0]) || "Multi",
      chainSymbol: item.chain || (item.chains && item.chains[0]) || "Multi",
      chainLabel: item.chain || "Multi",
      name: `${item.name} 路 ${item.category || "DeFi"}`,
      address: "",
      createdAt: null,
      age: "live",
      reserveUsd: item.tvl,
      volumeH1: Math.abs(item.tvl * (item.change1d || 0) / 100),
      volumeM5: 0,
      priceChangeH1: item.change1d,
      buysH1: 0,
      sellsH1: 0,
      buyersH1: 0,
      sellersH1: 0,
      apy: null,
      dex: item.name,
      source: "defillama",
      sourceLabel: "DefiLlama Protocols",
      sourceUrl: item.sourceUrl
    };
    mapped.signal = item.tvl >= 1_000_000_000 ? "strong" : item.tvl >= 100_000_000 ? "watch" : "thin";
    return mapped;
  });
}

async function buildDashboard({ includeYields = true } = {}) {
  const now = new Date().toISOString();

  let llamaChains = [];
  try {
    const llamaRaw = await fetchJson("https://api.llama.fi/v2/chains", "DefiLlama chains", {
      timeoutMs: 15_000,
      retries: 1
    });
    llamaChains = Array.isArray(llamaRaw) ? llamaRaw : [];
  } catch {
    llamaChains = [];
  }

  const [protocolsResult, stablecoins] = await Promise.all([fetchTopProtocols(), fetchStablecoinChains()]);

  let yieldPools = { ok: false, pools: [], total: 0, error: "skipped" };
  if (includeYields) {
    yieldPools = await fetchYieldPools();
  } else if (cache.yields) {
    yieldPools = { ok: true, pools: cache.yields, total: cache.yields.length, cached: true, error: null };
  }

  const state = await readState();
  if (!state.tvlBornAt) state.tvlBornAt = {};
  if (!state.seededAt) state.seededAt = now;

  // Discover truly new mainnets via DefiLlama historical first-TVL date (not "first seen by this app").
  let discoveredChains = await discoverNewMainnets(llamaChains, state, {
    fetchBudget: includeYields ? 28 : 16
  });
    state.updatedAt = now;
    await writeState(state);

  const aux = cache.aux || null;
  const histSpots = cache.histSpots || { ok: false, items: [], source: crossVerify.sourceResult("llama-hist", false, "pending") };

  // DEX feed uses raw DefiLlama DEX overview only (no TVL delta / surge heuristics).
  const dexFeedRaw = buildDexFeed(aux);

  const volumeByChain = aux?.dexs
    ? aux.dexs.volumeByChain instanceof Map
      ? aux.dexs.volumeByChain
      : new Map(Object.entries(aux.dexs.volumeByChain || {}))
    : new Map();

  discoveredChains = discoveredChains
    .map(chain =>
      enrichChainNetworkMeta(
        {
          ...chain,
          dexVolume24h: crossVerify.findMapValue(volumeByChain, [chain.name])
        },
        aux?.chainlist
      )
    )
    .sort((a, b) => a.ageDays - b.ageDays || b.tvl - a.tvl);

  const chains = CORE_CHAINS.map(config => {
    const match = llamaChains.find(chain =>
      config.aliases.some(alias => crossVerify.chainKeysMatch(alias, chain.name)) ||
      crossVerify.chainKeysMatch(config.label, chain.name)
    );
    const aliases = [...config.aliases, config.label].filter(Boolean);
    const stable = (stablecoins.items || []).find(item =>
      aliases.some(alias => crossVerify.chainKeysMatch(alias, item.name))
    );
    const dexVolume24h = crossVerify.findMapValue(volumeByChain, aliases);
    const fees24h = aux?.fees
      ? crossVerify.findMapValue(
          aux.fees.feesByChain instanceof Map
            ? aux.fees.feesByChain
            : new Map(Object.entries(aux.fees.feesByChain || {})),
          aliases
        )
      : 0;
    return {
      symbol: config.symbol,
      label: config.label,
      type: config.type,
      stack: config.stack,
      tvl: match ? num(match.tvl) : null,
      tokenSymbol: match ? match.tokenSymbol : null,
      chainId: match ? match.chainId : null,
      dexVolume24h,
      fees24h,
      poolVolumeH1: 0,
      poolReserveUsd: 0,
      poolTxH1: 0,
      stablecoinUsd: stable ? stable.circulatingUsd : null,
      dataOk: Boolean(match),
      source: "defillama",
      sourceUrl: match
        ? `https://defillama.com/chain/${encodeURIComponent(match.name)}`
        : "https://defillama.com/chains"
    };
  }).sort((a, b) => num(b.tvl) - num(a.tvl) || num(b.dexVolume24h) - num(a.dexVolume24h));

  const tvlRankingRaw = [...llamaChains]
    .filter(chain => num(chain.tvl) > 0)
    .sort((a, b) => num(b.tvl) - num(a.tvl))
    .slice(0, 30)
    .map((chain, index) => ({
      rank: index + 1,
        name: chain.name,
        tokenSymbol: chain.tokenSymbol || "",
        chainId: chain.chainId || null,
        tvl: num(chain.tvl),
      source: "defillama",
      sourceUrl: `https://defillama.com/chain/${encodeURIComponent(chain.name)}`
    }));
  const tvlRanking = await attachChainTvlChanges(tvlRankingRaw);

  const rankingTargets = [
    ...CORE_CHAINS.map(config => config.label),
    ...discoveredChains.slice(0, 16).map(chain => chain.name)
  ];
  const cachedChainDexRankings = aux?.dexs?.chainDexRankings || {};
  const chainDexRankings =
    cachedChainDexRankings && Object.keys(cachedChainDexRankings).length
      ? cachedChainDexRankings
      : await refreshChainDexRankings(rankingTargets);
  if (aux?.dexs) {
    aux.dexs.chainDexRankings = chainDexRankings;
    cache.aux = serializeAux(aux);
    cache.auxAt = Date.now();
  }
  const chainDexInflow = assembleChainDexBoard(chainDexRankings, discoveredChains);

  const chainlistHydrated = hydrateChainlist(aux?.chainlist);
  const l2beatLiveSlugs = new Set((aux?.l2beat?.items || []).map(item => item.slug).filter(Boolean));
  const upcomingBoard =
    cache.upcomingBoard && Date.now() - cache.upcomingBoardAt < cache.upcomingBoardTtlMs * 2
      ? cache.upcomingBoard
      : null;
  if (!upcomingBoard) {
    scheduleUpcomingRefresh(false);
  }
  const upcomingMainnetsRaw =
    upcomingBoard?.items ||
    crossVerify.discoverUpcomingMainnets({
      chainlist: chainlistHydrated,
      llamaChains,
      configScan: aux?.l2beatUpcomingScan || null,
      l2beatLiveSlugs
    });
  const upcomingVerificationPreset = upcomingBoard?.verification || null;

  const topDexesRaw = aux?.dexs?.top?.length
    ? aux.dexs.top.slice(0, 15).map(item => ({
        name: item.name,
        volume24h: item.volume24h,
        change1d: item.change1d ?? null,
        chains: [item.name],
        source: "llama-dexs",
        sourceUrl: `https://defillama.com/chain/${encodeURIComponent(item.name)}`
      }))
    : (protocolsResult.items || [])
        .filter(item => /dex|amm|swap/i.test(`${item.category} ${item.name}`))
        .slice(0, 15)
        .map(item => ({
          name: item.name,
          volume24h: item.tvl,
          change1d: item.change1d,
          chains: item.chains || [],
          source: "defillama",
          sourceUrl: item.sourceUrl
        }));

  const [topDexes, stablecoinItems] = await Promise.all([
    enrichDexTopChains(topDexesRaw, { limit: 8 }),
    enrichStablecoinChains(stablecoins.items || [], { limit: 6 })
  ]);

  const stablesSource = {
    source: crossVerify.sourceResult(
      "llama-stables",
      Boolean(stablecoins.items?.length),
      `${stablecoins.items?.length || 0} stable chains`
    )
  };

  // Rebuild Map objects if aux was loaded from JSON disk cache.
  const dexsForVerify = aux?.dexs
    ? {
        ...aux.dexs,
        volumeByChain: aux.dexs.volumeByChain instanceof Map
          ? aux.dexs.volumeByChain
          : new Map(Object.entries(aux.dexs.volumeByChain || {}))
      }
    : null;
  const feesForVerify = aux?.fees
    ? {
        ...aux.fees,
        feesByChain: aux.fees.feesByChain instanceof Map
          ? aux.fees.feesByChain
          : new Map(Object.entries(aux.fees.feesByChain || {}))
      }
    : null;

  const anomalySnapshot =
    cache.anomalies && Date.now() - cache.anomalyAt < cache.anomalyTtlMs * 4
      ? cache.anomalies
      : { items: [], verification: { okCount: 0, required: 3 } };
  if (!cache.anomalies || Date.now() - cache.anomalyAt >= cache.anomalyTtlMs) {
    scheduleAnomalyRefresh();
  }

  // Cross-panel verification runs server-side; panels only expose data when 鈮? sources agree.
  const verifications = {
    radar: crossVerify.verifyRadarPanel({
      chains,
      histSpotChecks: histSpots,
      l2beat: aux?.l2beat,
      chainlist: aux?.chainlist
        ? {
            ...aux.chainlist,
            byChainId: aux.chainlist.byChainId instanceof Map
              ? aux.chainlist.byChainId
              : new Map(Object.entries(aux.chainlist.byChainId || {}))
          }
        : null,
      stables: stablesSource
    }),
    discover: crossVerify.verifyDiscoverPanel({
      newChains: discoveredChains,
      chainlist: chainlistHydrated
        ? {
            ...chainlistHydrated,
            byChainId: chainlistHydrated.byChainId instanceof Map
              ? chainlistHydrated.byChainId
              : new Map(Object.entries(chainlistHydrated.byChainId || {}))
          }
        : null,
      l2beat: aux?.l2beat,
      llamaChainsSource: crossVerify.sourceResult("llama-chains", true, `${llamaChains.length} chains`)
    }),
    upcoming: upcomingVerificationPreset || crossVerify.verifyUpcomingPanel({
      upcomingMainnets: upcomingMainnetsRaw,
      configScan: aux?.l2beatUpcomingScan || null,
      chainlist: chainlistHydrated,
      l2beat: aux?.l2beat,
      llamaChainsSource: crossVerify.sourceResult("llama-chains", true, `${llamaChains.length} chains`)
    }),
    inflow: crossVerify.verifyInflowPanel({
      dexTopChains: dexFeedRaw.topChains,
      dexTopProtocols: dexFeedRaw.topProtocols,
      dexs: dexsForVerify,
      fees: feesForVerify,
      blockchair: aux?.blockchair
    }),
    tvl: crossVerify.verifyTvlPanel({
      tvlRanking,
      protocols: protocolsResult.items || [],
      l2beat: aux?.l2beat,
      blockchair: aux?.blockchair
    }),
    pools: crossVerify.verifyPoolsPanel({
      chainDexInflow,
      yieldsSource: crossVerify.sourceResult(
        "llama-dexs",
        Boolean(chainDexInflow.length),
        `${chainDexInflow.length} chains with DEX 24h`
      ),
      protocols: protocolsResult.items || [],
      dexs: dexsForVerify
    }),
    anomaly: anomalySnapshot.verification || crossVerify.verifyAnomalyPanel({
      anomalies: [],
      dexs: dexsForVerify,
      fees: feesForVerify,
      protocolsSource: crossVerify.sourceResult("llama-protocols", Boolean(protocolsResult.items?.length), "pending"),
      histSurgesSource: crossVerify.sourceResult("llama-hist", false, "pending")
    })
  };

  const panels = {
    radar: panelMeta(verifications.radar),
    discover: panelMeta(verifications.discover),
    upcoming: panelMeta(verifications.upcoming),
    anomaly: panelMeta(verifications.anomaly),
    inflow: panelMeta(verifications.inflow),
    tvl: panelMeta(verifications.tvl),
    pools: panelMeta(verifications.pools)
  };

  const gatedChains = gateList(chains, verifications.radar);
  const gatedNewChains = gateList(discoveredChains, verifications.discover);
  const gatedUpcomingMainnets = gateList(upcomingMainnetsRaw, verifications.upcoming);
  const gatedAnomalies = gateAnomalyList(anomalySnapshot.items || [], verifications.anomaly);
  const gatedTvlRanking = gateList(tvlRanking, verifications.tvl);
  const gatedProtocols = gateList(protocolsResult.items || [], verifications.tvl);
  const gatedChainDexInflow = gateList(chainDexInflow, verifications.pools);
  const gatedDexFeed = gateDexFeed(dexFeedRaw, verifications.inflow);
  const gatedTopDexes = gateList(topDexes, verifications.inflow);
  const gatedStablecoins = gateList(stablecoinItems, verifications.tvl);
  const gatedL2beatTop = gateList(aux?.l2beat?.items?.slice(0, 12) || [], verifications.radar);
  const gatedBlockchair = gateList(aux?.blockchair?.items?.slice(0, 8) || [], verifications.tvl);

  const topTvlChain = gatedChains[0];

  return {
    generatedAt: now,
    stale: false,
    coreChainCount: CORE_CHAINS.length,
    panels,
    metrics: {
      topTvlChain: topTvlChain ? topTvlChain.symbol : null,
      topTvlUsd: topTvlChain ? topTvlChain.tvl : null,
      totalCoreTvl: gatedChains.reduce((sum, chain) => sum + num(chain.tvl), 0),
      dexVolume24h: gatedDexFeed.total24h || 0,
      dexChainCount: gatedChainDexInflow.length,
      anomalyCount: gatedAnomalies.length,
      topAnomalyHeadline: gatedAnomalies[0]?.headline || null,
      topAnomalyChange: gatedAnomalies[0]?.change1dPct ?? null,
      newMainnets: gatedNewChains.length,
      upcomingMainnets: gatedUpcomingMainnets.length,
      topDexChain: gatedChainDexInflow[0]?.chainSymbol || null,
      topDexVolume: gatedChainDexInflow[0]?.totalVolume24h || null
    },
    chains: gatedChains,
    tvlRanking: gatedTvlRanking,
    newChains: gatedNewChains,
    upcomingMainnets: gatedUpcomingMainnets,
    upcomingMeta: {
      scannedAt: upcomingBoard?.scannedAt || null,
      nextScanAt: upcomingBoard?.nextScanAt || null,
      datedCount: upcomingBoard?.datedCount ?? gatedUpcomingMainnets.filter(item => item.launchDate).length,
      incubatingCount: upcomingBoard?.incubatingCount ?? gatedUpcomingMainnets.filter(item => item.segment === "incubating").length,
      ready: panels.upcoming.ready,
      verifiedSources: panels.upcoming.verifiedSources,
      cadence: "light:1m 路 heavy:10m 路 yields:15m"
    },
    anomalies: gatedAnomalies,
    anomalyPushFeed: gateList(anomalySnapshot.pushFeed || [], verifications.anomaly),
    anomalyMeta: {
      scannedAt: anomalySnapshot.scannedAt || null,
      count: gatedAnomalies.length,
      dualCount: anomalySnapshot.dualCount || gatedAnomalies.filter(item => item.signalKind === "dual").length,
      bridgeFlowCandidates: anomalySnapshot.bridgeFlowCandidates || 0,
      lpFlowCandidates: anomalySnapshot.lpFlowCandidates || 0,
      flowNetworks: anomalySnapshot.flowNetworks || 0,
      flowScannedNetworks: anomalySnapshot.flowScannedNetworks || 0,
      scannedChains: anomalySnapshot.scannedChains || 0,
      thresholdPct: 12,
      ready: panels.anomaly.ready,
      verifiedSources: panels.anomaly.verifiedSources,
      philosophy: anomalySnapshot.philosophy || "monitor-all-programmable-chains 路 dual-confirm token+DEX"
    },
    dexFeed: gatedDexFeed,
    chainDexInflow: gatedChainDexInflow,
    pools: [],
    protocols: gatedProtocols,
    topDexes: gatedTopDexes,
    l2beatTop: gatedL2beatTop,
    blockchair: gatedBlockchair,
    stablecoins: gatedStablecoins,
    dexProfiles: [],
    dexBoosts: []
  };
}

async function ensureDashboardChainDexRankings(dashboard) {
  if (!dashboard || !dashboardChainDexIsStale(dashboard)) return dashboard;
  const rankingTargets = [
    ...CORE_CHAINS.map(config => config.label),
    ...(dashboard.chainDexInflow || [])
      .filter(item => item.segment === "new")
      .slice(0, 16)
      .map(item => item.chainName)
  ];
  const chainDexRankings = await refreshChainDexRankings(rankingTargets);
  if (cache.aux?.dexs) {
    cache.aux.dexs.chainDexRankings = chainDexRankings;
    cache.auxAt = Date.now();
  }
  const discoveredChains = (dashboard.chainDexInflow || [])
    .filter(item => item.segment === "new")
    .map(item => ({
      name: item.chainName,
      tokenSymbol: item.chainSymbol,
      ageDays: item.ageDays,
      sourceUrl: item.sourceUrl
    }));
  const chainDexInflow = assembleChainDexBoard(chainDexRankings, discoveredChains);
  const poolsReady = dashboard.panels?.pools?.ready;
  return {
    ...dashboard,
    chainDexInflow: poolsReady ? chainDexInflow : dashboard.chainDexInflow
  };
}

async function refreshDashboard({ includeYields = false } = {}) {
  while (cache.refreshing) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  cache.refreshing = true;
  try {
    const previousDashboard = cache.dashboard;
    const dashboard = mergeDashboardWithPrevious(await buildDashboard({ includeYields }), previousDashboard);
    cache.dashboard = dashboard;
    cache.at = Date.now();
    await saveDiskCache();
    console.log(`Dashboard refreshed at ${dashboard.generatedAt} 路 chains=${dashboard.chains.length} dexChains=${dashboard.chainDexInflow?.length || 0} yields=${includeYields}`);
    return dashboard;
  } catch (error) {
    console.error("Dashboard refresh failed:", error.message);
    throw error;
  } finally {
    cache.refreshing = false;
  }
}

function scheduleBackgroundRefresh(includeYields = true) {
  setTimeout(() => {
    refreshDashboard({ includeYields }).catch(() => {});
  }, 50);
}

function scheduleHeavyDashboardRefresh() {
  scheduleBackgroundRefresh(false);
}

function scheduleYieldsDashboardRefresh() {
  scheduleBackgroundRefresh(true);
}

function serializeAux(aux) {
  if (!aux) return null;
  return {
    l2beat: aux.l2beat
      ? { ok: aux.l2beat.ok, items: aux.l2beat.items, source: aux.l2beat.source }
      : null,
    chainlist: aux.chainlist
      ? {
          ok: aux.chainlist.ok,
          items: (aux.chainlist.items || []).slice(0, 80),
          incubatingMainnets: aux.chainlist.incubatingMainnets || [],
          byChainId: Object.fromEntries(
            [...(aux.chainlist.byChainId instanceof Map ? aux.chainlist.byChainId.entries() : Object.entries(aux.chainlist.byChainId || {}))].slice(0, 200)
          ),
          source: aux.chainlist.source
        }
      : null,
    blockchair: aux.blockchair
      ? { ok: aux.blockchair.ok, items: aux.blockchair.items, byId: aux.blockchair.byId, source: aux.blockchair.source }
      : null,
    dexs: aux.dexs
      ? {
          ok: aux.dexs.ok,
          total24h: aux.dexs.total24h,
          change1d: aux.dexs.change1d,
          top: aux.dexs.top,
          topProtocols: aux.dexs.topProtocols || [],
          volumeByChain: Object.fromEntries(
            aux.dexs.volumeByChain instanceof Map ? aux.dexs.volumeByChain.entries() : Object.entries(aux.dexs.volumeByChain || {})
          ),
          chainDexRankings: aux.dexs.chainDexRankings || {},
          surgeProtocols: aux.dexs.surgeProtocols || [],
          source: aux.dexs.source
        }
      : null,
    fees: aux.fees
      ? {
          ok: aux.fees.ok,
          total24h: aux.fees.total24h,
          change1d: aux.fees.change1d,
          top: aux.fees.top,
          surgeProtocols: aux.fees.surgeProtocols || [],
          feesByChain: Object.fromEntries(
            aux.fees.feesByChain instanceof Map ? aux.fees.feesByChain.entries() : Object.entries(aux.fees.feesByChain || {})
          ),
          source: aux.fees.source
        }
      : null,
    l2beatUpcomingScan: aux.l2beatUpcomingScan
      ? {
          ok: aux.l2beatUpcomingScan.ok,
          scanned: aux.l2beatUpcomingScan.scanned,
          targetCount: aux.l2beatUpcomingScan.targetCount,
          slugTotal: aux.l2beatUpcomingScan.slugTotal,
          hits: aux.l2beatUpcomingScan.hits || [],
          source: aux.l2beatUpcomingScan.source
        }
      : null
  };
}

let auxRefreshing = false;
async function refreshAuxSources({ force = false } = {}) {
  if (auxRefreshing) return;
  if (!force && cache.aux && Date.now() - cache.auxAt < cache.auxTtlMs) return;
  auxRefreshing = true;
  try {
    const aux = await crossVerify.fetchAuxSources();
    const coreRankingTargets = CORE_CHAINS.map(config => config.label);
    if (aux?.dexs) {
      aux.dexs.chainDexRankings = await refreshChainDexRankings(coreRankingTargets);
    }
    cache.aux = serializeAux(aux);
    cache.auxAt = Date.now();

    let llamaChains = [];
    try {
      const llamaRaw = await fetchJson("https://api.llama.fi/v2/chains", "DefiLlama chains", {
        timeoutMs: 15_000,
        retries: 1
      });
      llamaChains = Array.isArray(llamaRaw) ? llamaRaw : [];
    } catch {
      // ignore
    }
    cache.histSpots = await crossVerify.fetchHistSpotChecks(CORE_CHAINS, llamaChains);
    cache.histSpotsAt = Date.now();
    await saveDiskCache();

    // Don't rebuild inline (too heavy). Let next dashboard refresh pick up aux/histSpots.
    scheduleBackgroundRefresh(false);

    const ok = [
      cache.aux?.l2beat?.ok,
      cache.aux?.chainlist?.ok,
      cache.aux?.blockchair?.ok,
      cache.aux?.dexs?.ok,
      cache.aux?.fees?.ok
    ].filter(Boolean).length;
    console.log(
      `Aux sources refreshed 路 ok=${ok}/5 路 histSpots=${cache.histSpots?.items?.length || 0}`
    );
    scheduleAnomalyRefresh();
    if (!cache.upcomingBoard || Date.now() - cache.upcomingBoardAt >= cache.upcomingBoardTtlMs) {
      scheduleUpcomingRefresh(false);
    }
  } catch (error) {
    console.error("Aux refresh failed:", error.message);
  } finally {
    auxRefreshing = false;
  }
}

function scheduleAuxRefresh() {
  setTimeout(() => {
    refreshAuxSources().catch(() => {});
  }, 200);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

async function getProtocolsCatalog() {
  if (cache.protocolsCatalog && Date.now() - cache.protocolsCatalogAt < cache.protocolsCatalogTtlMs) {
    return cache.protocolsCatalog;
  }
  const catalog = await chainWatch.fetchProtocolsCatalog();
  cache.protocolsCatalog = catalog;
  cache.protocolsCatalogAt = Date.now();
  return catalog;
}

async function buildChainWatchResponse({
  userId = null,
  walletAddress = null,
  tier = "free",
  selections = [],
  push = {},
  upcomingSubscriptions = [],
  watchUpcomingMainnets = false
} = {}) {
  let normalizedTier = chainWatch.normalizeTier(tier);
  if (userId) {
    const wallet = walletAddress || null;
    let member = await membership.getMembershipForUser(userId, wallet);
    if (!member.active) {
      const linked = await membership.ensureUserLinked({ userId, walletAddress: wallet });
      if (linked.fromKey && linked.userId) {
        await watchStore.linkWatchConfig(linked.fromKey, linked.userId);
      }
      member = await membership.getMembershipForUser(linked.userId, linked.walletAddress);
    }
    normalizedTier = member.active ? member.tier : "free";
  } else {
    normalizedTier = "free";
  }
  const limit = chainWatch.chainLimitForTier(normalizedTier);
  const picks = (selections || []).slice(0, limit);

  const cacheKey = JSON.stringify({ tier: normalizedTier, selections: picks.map(item => item.symbol || item) });
  const cached = cache.chainWatchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < cache.chainWatchTtlMs) {
    return { ...cached.payload, cached: true };
  }

  if (!cache.aux) {
    scheduleAuxRefresh();
  }

  let llamaChains = [];
  try {
    const llamaRaw = await fetchJson("https://api.llama.fi/v2/chains", "DefiLlama chains", {
      timeoutMs: 15_000,
      retries: 0
    });
    llamaChains = Array.isArray(llamaRaw) ? llamaRaw : [];
  } catch {
    llamaChains = cache.dashboard?.tvlRanking?.map(item => ({ name: item.name, tvl: item.tvl, chainId: item.chainId, tokenSymbol: item.tokenSymbol })) || [];
  }

  const [stablecoins, protocolsCatalog] = await Promise.all([
    cache.dashboard?.stablecoins?.length
      ? Promise.resolve({ ok: true, items: cache.dashboard.stablecoins, cached: true, error: null })
      : fetchStablecoinChains(),
    cache.dashboard?.protocols?.length
      ? Promise.resolve({ ok: true, items: cache.dashboard.protocols, cached: true, error: null })
      : getProtocolsCatalog()
  ]);
  const aux = cache.aux || {};
  const volumeByChain =
    aux.dexs?.volumeByChain instanceof Map
      ? aux.dexs.volumeByChain
      : new Map(Object.entries(aux.dexs?.volumeByChain || {}));
  const feesByChain =
    aux.fees?.feesByChain instanceof Map
      ? aux.fees.feesByChain
      : new Map(Object.entries(aux.fees?.feesByChain || {}));

  const board = await chainWatch.buildChainWatchBoard({
    tier: normalizedTier,
    selections: picks,
    context: {
      llamaChains,
      protocols: protocolsCatalog.items || [],
      stableRows: stablecoins.items || [],
      yieldsPools: cache.yields || [],
      dexRankings: aux.dexs?.chainDexRankings || {},
      volumeByChain,
      feesByChain,
      dexChange1d: aux.dexs?.change1d ?? null,
      llamaSource: crossVerify.sourceResult("llama-chains", llamaChains.length > 0, `${llamaChains.length} chains`),
      dexSource: aux.dexs?.source || crossVerify.sourceResult("llama-dexs", false, "pending"),
      stableSource: stablecoins.ok
        ? crossVerify.sourceResult("llama-stables", true, `${stablecoins.items?.length || 0} chains`)
        : crossVerify.sourceResult("llama-stables", false, "pending")
    }
  });

  const gatedSnapshots = gateList(board.snapshots || [], board.verification);
  let gatedPush = gateList(board.pushFeed || [], board.verification);
  const memberActive = normalizedTier !== "free";
  if (memberActive && (watchUpcomingMainnets || (upcomingSubscriptions || []).length)) {
    const upcomingItems =
      cache.upcomingBoard?.items ||
      cache.dashboard?.upcomingMainnets ||
      [];
    const upcomingPush = crossVerify.buildUpcomingWatchPushFeed({
      items: upcomingItems,
      subscriptions: upcomingSubscriptions,
      watchAll: watchUpcomingMainnets
    });
    gatedPush = [...upcomingPush, ...gatedPush];
  }

  if (normalizedTier === "pro" && userId) {
    try {
      const watchConfig = await watchStore.getWatchConfig(userId);
      const proResult = await proWatch.scanProWatches(
        watchConfig.pro || {},
        watchConfig.pushState?.proSnapshots || {}
      );
      if (Object.keys(proResult.proSnapshots || {}).length) {
        await watchStore.updatePushState(userId, { proSnapshots: proResult.proSnapshots });
      }
      gatedPush = [...(proResult.pushItems || []), ...gatedPush];
    } catch {
      // keep chain watch response usable if pro scan fails
    }
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    cached: false,
    tier: board.tier,
    limit: board.limit,
    selected: board.selected,
    membership: board.membership,
    pushChannels: {
      ...board.pushChannels,
      telegram: {
        ...board.pushChannels.telegram,
        ...(push.telegram || {}),
        enabled: memberActive,
        status: memberActive ? "ready" : "member_only"
      },
      wechat: {
        ...board.pushChannels.wechat,
        ...(push.wechat || {}),
        enabled: memberActive,
        status: memberActive ? "ready" : "member_only"
      }
    },
    snapshots: gatedSnapshots,
    pushFeed: gatedPush,
    upcomingWatch: {
      enabled: memberActive && Boolean(watchUpcomingMainnets),
      subscribedCount: memberActive ? (upcomingSubscriptions || []).length : 0,
      memberOnly: true
    },
    panels: { chainWatch: panelMeta(board.verification) }
  };

  cache.chainWatchCache.set(cacheKey, { at: Date.now(), payload });
  return payload;
}

async function getChainWatchResolveContext() {
  if (!cache.aux?.chainlist || Date.now() - cache.auxAt >= cache.auxTtlMs) {
    await refreshAuxSources().catch(() => {});
  }
  let llamaChains = [];
  try {
    const llamaRaw = await fetchJson("https://api.llama.fi/v2/chains", "DefiLlama chains", {
      timeoutMs: 15_000,
      retries: 0
    });
    llamaChains = Array.isArray(llamaRaw) ? llamaRaw : [];
  } catch {
    llamaChains =
      cache.dashboard?.tvlRanking?.map(item => ({
        name: item.name,
        tvl: item.tvl,
        chainId: item.chainId,
        tokenSymbol: item.tokenSymbol
      })) || [];
  }
  return {
    chainlist: hydrateChainlist(cache.aux?.chainlist),
    llamaChains
  };
}

function buildPushContentFingerprint() {
  const anomalyKeys = gateList(cache.anomalies?.pushFeed || [], cache.anomalies?.verification)
    .slice(0, 20)
    .map(item => pushDispatcher.pushItemKey(item));
  const memeKeys = pushDispatcher
    .buildMemePushFeed(cache.memeMonitor?.items || [])
    .slice(0, 12)
    .map(item => pushDispatcher.pushItemKey(item));
  const upcomingKeys = (cache.upcomingBoard?.items || [])
    .slice(0, 15)
    .map(item => `upcoming:${item.key || item.chainId || item.name || ""}`);
  return [anomalyKeys.join("|"), memeKeys.join("|"), upcomingKeys.join("|")].join("::");
}

function notePushContentUpdate(source) {
  if (!AUTO_PUSH_ON_UPDATE) return;
  const next = buildPushContentFingerprint();
  const prev = cache.pushContentFingerprint || "";
  cache.pushContentFingerprint = next;
  cache.pushContentFingerprintAt = Date.now();
  if (!prev || prev === next) return;
  console.log(`Monitor content updated 路 ${source} 路 scheduling member push`);
  clearTimeout(pushOnUpdateTimer);
  pushOnUpdateTimer = setTimeout(() => {
    schedulePushCycle().catch(error => {
      console.error("Auto push on update failed:", error.message);
    });
  }, 1500);
}

async function runMonitorRefreshCycle({ force = false } = {}) {
  await refreshAnomalyMonitor().catch(() => {});
  await fetchMemeMonitor({ force }).catch(() => {});
  await refreshUpcomingBoard({ force }).catch(() => {});
}

async function resolveAuthContext({ userId, walletAddress }) {
  if (!userId && !walletAddress) throw new Error("缂哄皯鐢ㄦ埛韬唤");
  const linked = await membership.ensureUserLinked({ userId, walletAddress });
  if (linked.fromKey && linked.userId) {
    await watchStore.linkWatchConfig(linked.fromKey, linked.userId);
  }
  if (!linked.userId) throw new Error("鏃犳硶璇嗗埆鐢ㄦ埛");
  const member = await membership.getMembershipForUser(linked.userId, linked.walletAddress);
  return {
    userId: linked.userId,
    walletAddress: linked.walletAddress,
    member,
    linked: Boolean(linked.linked)
  };
}

async function schedulePushCycle() {
  if (pushCycleRunning) return null;
  pushCycleRunning = true;
  try {
    const summary = await pushDispatcher.runPushCycle({
      buildChainWatchResponse,
      anomalyPushFeed: gateList(cache.anomalies?.pushFeed || [], cache.anomalies?.verification),
      memeItems: cache.memeMonitor?.items || []
    });
    if (summary.dispatched > 0) {
      console.log(`Push cycle 路 users=${summary.scanned} dispatched=${summary.dispatched} errors=${summary.errors}`);
    }
    return summary;
  } catch (error) {
    console.error("Push cycle failed:", error.message);
    return null;
  } finally {
    pushCycleRunning = false;
  }
}

async function handleApi(req, res) {
  if (req.url.startsWith("/api/cron/")) {
    const authHeader = req.headers.authorization || "";
    if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
      sendJson(res, 401, { error: "Unauthorized" });
      return true;
    }
    try {
      if (req.url.startsWith("/api/cron/watch")) {
        const before = cache.pushContentFingerprint || "";
        await runMonitorRefreshCycle({ force: false });
        let push = null;
        if (cache.pushContentFingerprint && cache.pushContentFingerprint !== before) {
          clearTimeout(pushOnUpdateTimer);
          push = await schedulePushCycle();
        }
        sendJson(res, 200, {
          ok: true,
          at: new Date().toISOString(),
          changed: cache.pushContentFingerprint !== before,
          fingerprint: cache.pushContentFingerprint,
          push
        });
        return true;
      }
      if (req.url.startsWith("/api/cron/refresh")) {
        await runMonitorRefreshCycle({ force: false });
        sendJson(res, 200, { ok: true, at: new Date().toISOString(), fingerprint: cache.pushContentFingerprint });
        return true;
      }
      sendJson(res, 404, { error: "Unknown cron job" });
    } catch (error) {
      sendJson(res, 500, { error: error.message });
    }
    return true;
  }

  if (req.url.startsWith("/api/meme-monitor")) {
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      const force = url.searchParams.get("force") === "1";
      if (cache.memeMonitor && !force) {
        const payload =
          memeMonitorRefreshing || isMemeMetaStale(cache.memeMonitor.meta)
            ? { ...cache.memeMonitor, refreshing: true }
            : cache.memeMonitor;
        sendJson(res, 200, payload);
        if (
          !memeMonitorRefreshing &&
          (Date.now() - cache.memeMonitorAt >= cache.memeMonitorTtlMs || isMemeMetaStale(cache.memeMonitor.meta))
        ) {
          fetchMemeMonitor({ force: true }).catch(() => {});
        }
        return true;
      }
      if (force && cache.memeMonitor && memeMonitorRefreshing) {
        sendJson(res, 200, { ...cache.memeMonitor, refreshing: true });
        return true;
      }
      if (force && cache.memeMonitor) {
        const payload = await fetchMemeMonitor({ force: true });
        sendJson(res, 200, payload);
        return true;
      }
      const payload = await fetchMemeMonitor({ force: true });
      sendJson(res, 200, payload);
    } catch (error) {
      sendJson(res, 502, {
        generatedAt: new Date().toISOString(),
        items: [],
        meta: { count: 0, scanned: 0, error: error.message }
      });
    }
    return true;
  }

  if (req.url.startsWith("/api/flow-monitor/plan")) {
    const chains = (cache.dashboard?.chains || CORE_CHAINS).map(chain => ({
      name: chain.label || chain.name || chain.chainName,
      chainId: chain.chainId || null,
      rpcUrl: chain.rpcUrl || null,
      websocketRpcUrl: chain.websocketRpcUrl || null
    }));
    sendJson(res, 200, {
      generatedAt: new Date().toISOString(),
      thresholdPct: flowMonitor.SURGE_THRESHOLD_PCT,
      modules: flowMonitor.MODULES,
      eventSignatures: flowMonitor.EVENT_SIGNATURES,
      knownTopic0: flowMonitor.KNOWN_TOPIC0,
      plan: flowMonitor.buildListenerPlan(chains)
    });
    return true;
  }

  if (req.url.startsWith("/api/flow-monitor/events") && req.method === "POST") {
    try {
      const authHeader = req.headers.authorization || "";
      if (process.env.FLOW_MONITOR_SECRET && authHeader !== `Bearer ${process.env.FLOW_MONITOR_SECRET}`) {
        sendJson(res, 401, { error: "Unauthorized" });
        return true;
      }
      const body = await readJsonBody(req);
      if (body.baselines && typeof body.baselines === "object") {
        cache.flowMonitor.baselines = { ...cache.flowMonitor.baselines, ...body.baselines };
      }
      const incoming = Array.isArray(body.events) ? body.events : [body];
      const accepted = [];
      for (const event of incoming) {
        const normalized = flowMonitor.normalizeFlowEvent(event);
        if (normalized.module === flowMonitor.MODULES.bridge) {
          cache.flowMonitor.bridgeEvents.push(normalized);
          accepted.push(normalized);
        }
      }
      const maxEvents = 5_000;
      cache.flowMonitor.bridgeEvents = cache.flowMonitor.bridgeEvents.slice(-maxEvents);
      cache.anomalyAt = 0;
      refreshAnomalyMonitor().catch(() => {});
      sendJson(res, 200, {
        ok: true,
        accepted: accepted.length,
        bridgeEvents: cache.flowMonitor.bridgeEvents.length
      });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.url.startsWith("/api/watch/resolve-chain") && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const ctx = await resolveAuthContext(body);
      if (!ctx.member.active) throw new Error("Membership is required");
      const chainId = body.chainId;
      const name = String(body.name || "").trim();
      if (chainId == null && !name) throw new Error("Chain ID or network name is required");
      const context = await getChainWatchResolveContext();
      const chain = await chainWatch.resolveChainWatchImport(body, context);
      sendJson(res, 200, { chain, at: new Date().toISOString() });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.url.startsWith("/api/push/now") && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const ctx = await resolveAuthContext(body);
      if (!ctx.member.active) throw new Error("Membership is required");

      if (body.push) {
        await watchStore.mergeWatchConfig(ctx.userId, { push: body.push });
      }
      const config = await watchStore.getWatchConfig(ctx.userId);
      const livePush = body.push || config.push || {};
      const hasChannel = Boolean(
        (livePush.telegram?.token && livePush.telegram?.chatId) || livePush.wechat?.webhook
      );
      if (!hasChannel) throw new Error("Please configure Telegram or WeChat push first");

      if (!cache.anomalies || Date.now() - cache.anomalyAt >= cache.anomalyTtlMs) {
        await refreshAnomalyMonitor().catch(() => {});
      }
      if (!cache.memeMonitor?.items?.length) {
        await fetchMemeMonitor({ force: false }).catch(() => {});
      }
      if (!cache.upcomingBoard?.items?.length) {
        await refreshUpcomingBoard({ force: false }).catch(() => {});
      }

      const result = await pushDispatcher.dispatchUserPush(
        ctx.userId,
        { ...config, push: livePush },
        {
          force: true,
          walletAddress: ctx.walletAddress,
          buildChainWatchResponse,
          anomalyPushFeed: gateList(cache.anomalies?.pushFeed || [], cache.anomalies?.verification),
          memeItems: cache.memeMonitor?.items || []
        }
      );

      if (result.skipped && result.reason === "no fresh items") {
        throw new Error("No monitored content is ready to push yet");
      }
      if (result.skipped) {
        throw new Error(result.error || "鎺ㄩ€佸け璐ワ紝璇锋鏌?Bot Token / Chat ID / Webhook");
      }

      sendJson(res, 200, {
        ok: true,
        pushed: true,
        count: result.count,
        total: result.total,
        telegram: result.telegram,
        wechat: result.wechat,
        at: new Date().toISOString()
      });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.url.startsWith("/api/watch-config")) {
    try {
      if (req.method === "GET") {
        const url = new URL(req.url, `http://localhost:${port}`);
        const userId = url.searchParams.get("userId");
        const walletAddress = url.searchParams.get("walletAddress");
        if (!userId && !walletAddress) {
          sendJson(res, 400, { error: "缂哄皯 userId" });
          return true;
        }
        const ctx = await resolveAuthContext({ userId, walletAddress });
        const config = await watchStore.getWatchConfig(ctx.userId);
        sendJson(res, 200, {
          ...watchStore.clientSafeConfig(config),
          member: ctx.member
        });
        return true;
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const ctx = await resolveAuthContext(body);
        const member = ctx.member;
        const patch = {
          selections: Array.isArray(body.selections) ? body.selections : undefined,
          upcomingSubscriptions: Array.isArray(body.upcomingSubscriptions) ? body.upcomingSubscriptions : undefined,
          watchUpcomingMainnets:
            body.watchUpcomingMainnets != null ? Boolean(body.watchUpcomingMainnets) : undefined,
          push: body.push || undefined
        };
        if (member.tier === "pro" && body.pro) {
          patch.pro = {
            tokens: Array.isArray(body.pro.tokens) ? body.pro.tokens : undefined,
            wallets: Array.isArray(body.pro.wallets) ? body.pro.wallets : undefined
          };
        }
        const saved = await watchStore.mergeWatchConfig(ctx.userId, patch);
        sendJson(res, 200, watchStore.clientSafeConfig(saved));
        return true;
      }
      sendJson(res, 405, { error: "Method not allowed" });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.url.startsWith("/api/pro-watch") && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const ctx = await resolveAuthContext(body);
      const member = ctx.member;
      if (!member.active || member.tier !== "pro") throw new Error("闇€瑕?Pro 浼氬憳");

      const config = await watchStore.getWatchConfig(ctx.userId);
      const pro = { tokens: [...(config.pro?.tokens || [])], wallets: [...(config.pro?.wallets || [])] };
      const action = body.action;

      if (action === "add-token") {
        pro.tokens.push(proWatch.validateProTokenInput(body));
      } else if (action === "add-wallet") {
        pro.wallets.push(proWatch.validateProWalletInput(body));
      } else if (action === "remove-token") {
        pro.tokens = pro.tokens.filter(item => item.id !== body.id);
      } else if (action === "remove-wallet") {
        pro.wallets = pro.wallets.filter(item => item.id !== body.id);
      } else {
        throw new Error("鏃犳晥鎿嶄綔");
      }

      const saved = await watchStore.mergeWatchConfig(ctx.userId, { pro });
      sendJson(res, 200, { pro: saved.pro });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.url.startsWith("/api/data-storage")) {
    sendJson(res, 200, {
      login: {
        provider: "Privy",
        location: "Privy 浜戠 路 鍓嶇閫氳繃 ChainAuth.getUserId() 鑾峰彇鐢ㄦ埛 ID",
        fields: ["email", "google", "wallet"]
      },
      membership: {
        file: "membership-store.json",
        location: jsonStore.hasBlobToken()
          ? "Vercel Blob 鎸佷箙鍖栧瓨鍌紙鍒锋柊/閲嶅惎涓嶄涪澶憋級"
          : "鏈嶅姟鍣?JSON 路 Vercel 鏃?Blob 鏃朵负涓存椂 /tmp",
        fields: ["plan", "tier", "expiresAt", "txHash", "network", "walletAddress", "stablecoin"]
      },
      watch: {
        file: "watch-store.json",
        location: jsonStore.hasBlobToken()
          ? "Vercel Blob 鎸佷箙鍖栧瓨鍌紙鍒锋柊/閲嶅惎涓嶄涪澶憋級"
          : "鏈嶅姟鍣?JSON 路 鎸?userId 瀛樺偍",
        fields: [
          "selections",
          "upcomingSubscriptions",
          "watchUpcomingMainnets",
          "push.telegram",
          "push.wechat",
          "pro.tokens",
          "pro.wallets"
        ]
      },
      cache: {
        file: "dashboard-cache.json",
        note: "Dashboard scan cache only; no personal user data"
      }
    });
    return true;
  }

  if (req.url.startsWith("/api/membership/status")) {
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      const userId = url.searchParams.get("userId");
      const walletAddress = url.searchParams.get("walletAddress");
      const linked = await membership.ensureUserLinked({ userId, walletAddress });
      if (linked.fromKey && linked.userId) {
        await watchStore.linkWatchConfig(linked.fromKey, linked.userId);
      }
      const status = await membership.getMembershipForUser(linked.userId, linked.walletAddress);
      sendJson(res, 200, { ...status, catalog: membership.membershipCatalog() });
    } catch (error) {
      sendJson(res, 502, { error: error.message, tier: "free", limit: 0, active: false });
    }
    return true;
  }

  if (req.url.startsWith("/api/membership/activate") && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const status = await membership.activateMembership({
        userId: body.userId,
        planId: body.planId,
        txHash: body.txHash,
        network: body.network,
        stablecoin: body.stablecoin,
        walletAddress: body.walletAddress
      });
      sendJson(res, 200, status);
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.url.startsWith("/api/chain-watch")) {
    try {
      let body = { tier: "free", selections: [], push: {}, upcomingSubscriptions: [], watchUpcomingMainnets: false };
      if (req.method === "POST") {
        body = await readJsonBody(req);
        if (body.userId || body.walletAddress) {
          const ctx = await resolveAuthContext(body);
          await watchStore.mergeWatchConfig(ctx.userId, {
            selections: body.selections || [],
            upcomingSubscriptions: body.upcomingSubscriptions || [],
            watchUpcomingMainnets: Boolean(body.watchUpcomingMainnets),
            push: body.push || {}
          });
          body.userId = ctx.userId;
          body.walletAddress = ctx.walletAddress;
        }
      } else {
        const url = new URL(req.url, `http://localhost:${port}`);
        body = {
          tier: url.searchParams.get("tier") || "free",
          selections: (url.searchParams.get("chains") || "")
            .split(",")
            .map(item => item.trim())
            .filter(Boolean)
            .map(symbol => ({ symbol })),
          push: {}
        };
      }
      const payload = await buildChainWatchResponse(body);
      sendJson(res, 200, payload);
    } catch (error) {
      sendJson(res, 502, {
        generatedAt: new Date().toISOString(),
        snapshots: [],
        pushFeed: [],
        error: error.message
      });
    }
    return true;
  }

  if (req.url.startsWith("/api/upcoming")) {
    try {
      const stale =
        !cache.upcomingBoard ||
        !(cache.upcomingBoard.items || []).length ||
        Date.now() - cache.upcomingBoardAt >= cache.upcomingBoardTtlMs;
      if (stale) {
        if (cache.upcomingBoard) {
          scheduleUpcomingRefresh(false);
        } else {
          await refreshUpcomingBoard({ force: false });
        }
      }
      const board = cache.upcomingBoard || { items: [], verification: { okCount: 0, required: 3 } };
      const gated = gateList(board.items || [], board.verification);
      sendJson(res, 200, {
        generatedAt: new Date().toISOString(),
        upcomingMainnets: gated,
        upcomingMeta: {
          scannedAt: board.scannedAt || null,
          nextScanAt: board.nextScanAt || null,
          count: gated.length,
          datedCount: board.datedCount ?? gated.filter(item => item.launchDate).length,
          incubatingCount: board.incubatingCount ?? gated.filter(item => item.segment === "incubating").length,
          ready: panelReady(board.verification),
          verifiedSources: board.verification?.okCount || 0,
          cadence: "light:1m 路 heavy:10m 路 yields:15m",
          refreshing: upcomingRefreshing,
          stale
        },
        panels: { upcoming: panelMeta(board.verification) }
      });
    } catch (error) {
      sendJson(res, 502, {
        generatedAt: new Date().toISOString(),
        upcomingMainnets: [],
        error: error.message
      });
    }
    return true;
  }

  if (req.url.startsWith("/api/anomalies")) {
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      const force = url.searchParams.get("force") === "1";
      if (force) cache.anomalyAt = 0;
      if (force || !cache.anomalies || !(cache.anomalies.items || []).length || Date.now() - cache.anomalyAt >= cache.anomalyTtlMs) {
        await refreshAnomalyMonitor();
      }
      const snapshot = cache.anomalies || { items: [], verification: { okCount: 0, required: 3 } };
      const gated = gateAnomalyList(snapshot.items || [], snapshot.verification);
      sendJson(res, 200, {
        generatedAt: new Date().toISOString(),
        anomalies: gated,
        anomalyPushFeed: gateList(snapshot.pushFeed || [], snapshot.verification),
        anomalyMeta: {
          scannedAt: snapshot.scannedAt || null,
          count: gated.length,
          dualCount: snapshot.dualCount || gated.filter(item => item.signalKind === "dual").length,
          bridgeFlowCandidates: snapshot.bridgeFlowCandidates || 0,
          lpFlowCandidates: snapshot.lpFlowCandidates || gated.filter(item => item.signalKind === "lp").length,
          flowNetworks: snapshot.flowNetworks || 0,
          flowScannedNetworks: snapshot.flowScannedNetworks || 0,
          scannedChains: snapshot.scannedChains || 0,
          thresholdPct: 12,
          ready: panelReady(snapshot.verification),
          verifiedSources: snapshot.verification?.okCount || 0,
          philosophy: snapshot.philosophy || null
        },
        panels: { anomaly: panelMeta(snapshot.verification) }
      });
    } catch (error) {
      sendJson(res, 502, {
        generatedAt: new Date().toISOString(),
        anomalies: [],
        error: error.message
      });
    }
    return true;
  }

  if (req.url.startsWith("/api/dashboard")) {
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      const force = url.searchParams.get("force") === "1";

      const respondWithCache = async (extra = {}) => {
        const fresh = cache.at > 0 && Date.now() - cache.at < cache.ttlMs;
        if (!cache.dashboard) return false;
        let payload = fresh ? cache.dashboard : { ...cache.dashboard, stale: true };
        if (dashboardChainDexIsStale(payload)) {
          payload = await ensureDashboardChainDexRankings(payload);
          cache.dashboard = { ...cache.dashboard, chainDexInflow: payload.chainDexInflow };
        cache.at = Date.now();
          await saveDiskCache();
        }
        payload = await ensureDashboardInflowMetrics({
          ...payload,
          ...extra
        });
        sendJson(res, 200, payload);
        return true;
      };

      const scheduleDashboardRefresh = (includeYields = true) => {
        setImmediate(() => {
          refreshAuxSources({ force }).catch(() => {});
          refreshDashboard({ includeYields }).catch(() => {});
          refreshUpcomingBoard({ force: false }).catch(() => {});
          refreshAnomalyMonitor().catch(() => {});
          fetchMemeMonitor({ force }).catch(() => {});
        });
      };

      if (force) {
        if (await respondWithCache({ refreshing: true })) {
          scheduleDashboardRefresh(false);
          scheduleYieldsDashboardRefresh();
          return true;
        }
        await refreshAuxSources({ force: true });
        const dashboard = await refreshDashboard({ includeYields: false });
        refreshUpcomingBoard({ force: false }).catch(() => {});
        refreshAnomalyMonitor().catch(() => {});
        scheduleYieldsDashboardRefresh();
        fetchMemeMonitor({ force: true }).catch(() => {});
        sendJson(res, 200, await ensureDashboardInflowMetrics(cache.dashboard || dashboard));
        return true;
      }

      if (dashboardHasRealData(cache.dashboard)) {
        await respondWithCache();
        if (!(cache.at > 0 && Date.now() - cache.at < cache.ttlMs)) scheduleDashboardRefresh(true);
        if (!cache.aux) scheduleAuxRefresh();
        if (!cache.anomalies || Date.now() - cache.anomalyAt >= cache.anomalyTtlMs) scheduleAnomalyRefresh();
        return true;
      }

      if (cache.dashboard?.chains?.length) {
        await respondWithCache({ stale: true, partial: true });
        scheduleDashboardRefresh(Boolean(cache.yields));
        return true;
      }

      await refreshAuxSources({ force: false });
      const dashboard = await refreshDashboard({ includeYields: Boolean(cache.yields) });
      await refreshUpcomingBoard({ force: false });
      await refreshAnomalyMonitor();
      fetchMemeMonitor({ force: false }).catch(() => {});
      sendJson(res, 200, await ensureDashboardInflowMetrics(cache.dashboard || dashboard));
    } catch (error) {
      sendJson(res, 502, {
        generatedAt: new Date().toISOString(),
        error: error.message,
        chains: [],
        newChains: [],
        upcomingMainnets: [],
        anomalies: [],
        anomalyMeta: { count: 0, thresholdPct: 12 },
        chainDexInflow: [],
        pools: [],
        protocols: [],
        topDexes: [],
        stablecoins: [],
        dexFeed: { topChains: [], topProtocols: [], total24h: 0, change1d: null },
        panels: {}
      });
    }
    return true;
  }

  if (req.url.startsWith("/api/sources")) {
    sendJson(res, 200, {
      generatedAt: new Date().toISOString(),
      sources: Object.values(DATA_SOURCES)
    });
    return true;
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  if (req.url.startsWith("/api/") && (await handleApi(req, res))) return;

  const url = new URL(req.url, `http://localhost:${port}`);
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.join(root, path.normalize(requested));

  if (!filePath.startsWith(root)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const isIndex = requested === "/index.html";
    const payload = isIndex ? Buffer.from(bustAssetUrls(data.toString("utf8")), "utf8") : data;
    writeStaticFile(res, filePath, payload);
  });
});

let initPromise = null;

async function ensureInitialized() {
  if (!initPromise) {
    initPromise = (async () => {
      await bootstrapStorage();
      await loadDiskCache();
      if (isVercel() && !dashboardHasRealData(cache.dashboard)) {
        scheduleBackgroundRefresh(false);
      }
    })();
  }
  return initPromise;
}

async function handleVercelRequest(req, res) {
  const urlPath = (req.url || "/").split("?")[0];
  if (!urlPath.startsWith("/api/")) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }
  if (await handleApi(req, res)) return;
  sendJson(res, 404, { error: "Not found" });
}

module.exports = {
  ensureInitialized,
  handleVercelRequest
};

if (!isVercel()) {
  (async () => {
    await bootstrapStorage();
    await loadDiskCache();
server.listen(port, () => {
      console.log(`ChainSonar 閾惧０绾?running at http://localhost:${port}`);
      if (dashboardHasRealData(cache.dashboard)) {
        console.log(`Serving cached dashboard 路 chains=${cache.dashboard.chains.length}`);
      } else {
        scheduleBackgroundRefresh(false);
      }
      setTimeout(() => fetchMemeMonitor({ force: false }).catch(() => {}), 3_000);
      setTimeout(() => scheduleAuxRefresh(), 5_000);
      setTimeout(() => scheduleAnomalyRefresh(), 6_000);
      setTimeout(() => scheduleLightMetricsRefresh(), 7_000);
      setTimeout(() => scheduleUpcomingRefresh(true), 8_000);
      setInterval(() => scheduleAnomalyRefresh(), LIGHT_REFRESH_MS);
      setInterval(() => scheduleLightMetricsRefresh(), LIGHT_REFRESH_MS);
      setInterval(() => fetchMemeMonitor({ force: false }).catch(() => {}), LIGHT_REFRESH_MS);
      setInterval(() => scheduleHeavyDashboardRefresh(), HEAVY_REFRESH_MS);
      setInterval(() => scheduleYieldsDashboardRefresh(), YIELDS_REFRESH_MS);
      setInterval(() => scheduleUpcomingRefresh(true), cache.upcomingBoardTtlMs);
      setTimeout(() => schedulePushCycle().catch(() => {}), 30_000);
      setInterval(() => schedulePushCycle().catch(() => {}), PUSH_CYCLE_MS);
    });
  })();
}





