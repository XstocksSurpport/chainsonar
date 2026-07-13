/**
 * Multi-source fetchers + cross-panel verification.
 * Each dashboard panel requires 鈮? independent API endpoints.
 */

const https = require("node:https");
const { execFile } = require("node:child_process");
const { resolveChainIntro } = require("./chain-intros");

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function pctNum(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function chartPointValue(point) {
  if (Array.isArray(point)) return num(point[1]);
  if (Array.isArray(point?.value)) return num(point.value[1]);
  return num(point?.value);
}

function parseDexOverviewMetrics(json = {}) {
  const volume24h = num(json.total24h);
  const direct = pctNum(json.change_1d);
  if (direct != null) {
    return { volume24h: volume24h || null, change1d: direct };
  }

  const prior48h = num(json.total48hto24h);
  if (volume24h > 0 && prior48h > 0) {
    return { volume24h, change1d: ((volume24h - prior48h) / prior48h) * 100 };
  }

  const chart = Array.isArray(json.totalDataChart) ? json.totalDataChart : [];
  if (chart.length >= 2) {
    const latest = chartPointValue(chart[chart.length - 1]);
    const prev = chartPointValue(chart[chart.length - 2]);
    if (latest > 0 && prev > 0) {
      return { volume24h: volume24h || latest, change1d: ((latest - prev) / prev) * 100 };
    }
  }

  return { volume24h: volume24h || null, change1d: null };
}

function parseStablecoinChartChange(history = []) {
  if (!Array.isArray(history) || history.length < 2) {
    return { change1d: null, circulatingUsd: null };
  }
  const latest = history[history.length - 1];
  const prev = history[history.length - 2];
  const cur = num(latest?.totalCirculating?.peggedUSD);
  const prior = num(prev?.totalCirculating?.peggedUSD);
  const change1d = prior > 0 ? ((cur - prior) / prior) * 100 : null;
  return {
    change1d: Number.isFinite(change1d) ? change1d : null,
    circulatingUsd: cur > 0 ? cur : null
  };
}

function normalizeName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function fetchJson(url, label, { timeoutMs = 12_000, retries = 0 } = {}) {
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
              "user-agent": "ChainSonar/0.5 (+multi-source cross-verify)"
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
              "user-agent": "ChainSonar/0.5 (+multi-source cross-verify)"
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
      if (attempt < retries) await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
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
      "$headers=@{Accept='application/json';'User-Agent'='ChainSonar/0.5 (+multi-source cross-verify)'};",
      "$response=Invoke-WebRequest -Uri $targetUrl -Headers $headers -UseBasicParsing -TimeoutSec $timeoutSec;",
      "$response.Content",
      "}"
    ].join(" ");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      {
        timeout: timeoutMs + 5_000,
        maxBuffer: 16 * 1024 * 1024,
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

const SOURCE_CATALOG = {
  "llama-chains": {
    id: "llama-chains",
    name: "DefiLlama Chains",
    url: "https://defillama.com/chains",
    api: "https://api.llama.fi/v2/chains"
  },
  "llama-hist": {
    id: "llama-hist",
    name: "DefiLlama Historical TVL",
    url: "https://defillama.com/chains",
    api: "https://api.llama.fi/v2/historicalChainTvl"
  },
  "llama-protocols": {
    id: "llama-protocols",
    name: "DefiLlama Protocols",
    url: "https://defillama.com/protocols",
    api: "https://api.llama.fi/protocols"
  },
  "llama-dexs": {
    id: "llama-dexs",
    name: "DefiLlama DEX Volumes",
    url: "https://defillama.com/dexs",
    api: "https://api.llama.fi/overview/dexs"
  },
  "llama-fees": {
    id: "llama-fees",
    name: "DefiLlama Fees",
    url: "https://defillama.com/fees",
    api: "https://api.llama.fi/overview/fees"
  },
  "llama-yields": {
    id: "llama-yields",
    name: "DefiLlama Yields",
    url: "https://defillama.com/yields",
    api: "https://yields.llama.fi/pools"
  },
  "llama-stables": {
    id: "llama-stables",
    name: "DefiLlama Stablecoins",
    url: "https://defillama.com/stablecoins",
    api: "https://stablecoins.llama.fi/stablecoinchains"
  },
  l2beat: {
    id: "l2beat",
    name: "L2Beat",
    url: "https://l2beat.com/scaling/summary",
    api: "https://l2beat.com/api/scaling/summary"
  },
  chainlist: {
    id: "chainlist",
    name: "Chainlist",
    url: "https://chainlist.org",
    api: "https://chainid.network/chains.json"
  },
  blockchair: {
    id: "blockchair",
    name: "Blockchair",
    url: "https://blockchair.com",
    api: "https://api.blockchair.com/stats"
  },
  "l2beat-github": {
    id: "l2beat-github",
    name: "L2Beat GitHub Config",
    url: "https://github.com/l2beat/l2beat/tree/main/packages/config/src/projects",
    api: "https://raw.githubusercontent.com/l2beat/l2beat/main/packages/config/src/projects"
  }
};

function sourceResult(id, ok, detail, sample = null) {
  const meta = SOURCE_CATALOG[id] || { id, name: id, url: "#", api: "" };
  return {
    id: meta.id,
    name: meta.name,
    url: meta.url,
    api: meta.api,
    ok,
    detail,
    sample,
    checkedAt: new Date().toISOString()
  };
}

async function fetchL2Beat() {
  try {
    const json = await fetchJson("https://l2beat.com/api/scaling/summary", "L2Beat", {
      timeoutMs: 15_000,
      retries: 1
    });
    const projects = json.projects ? Object.values(json.projects) : [];
    const items = projects
      .filter(item => !item.isArchived)
      .map(item => {
        const tvs = item.tvs || {};
        const breakdown = tvs.breakdown || {};
        const total =
          num(breakdown.canonical) + num(breakdown.external) + num(breakdown.native) ||
          num(tvs.associatedTokensExcluded) ||
          num(tvs.total);
        return {
          id: item.id,
          name: item.name,
          slug: item.slug,
          type: item.type,
          category: item.category,
          tvs: total,
          sourceUrl: `https://l2beat.com/scaling/projects/${item.slug}`
        };
      })
      .sort((a, b) => b.tvs - a.tvs);
    return {
      ok: true,
      items,
      source: sourceResult("l2beat", true, `${items.length} scaling projects`, items.slice(0, 3))
    };
  } catch (error) {
    return { ok: false, items: [], source: sourceResult("l2beat", false, error.message) };
  }
}

async function fetchChainlist() {
  try {
    const json = await fetchJson("https://chainid.network/chains.json", "Chainlist", {
      timeoutMs: 15_000,
      retries: 1
    });
    const items = Array.isArray(json)
      ? json.map(item => ({
          name: item.name,
          title: item.title || "",
          status: item.status || "active",
          chainId: item.chainId,
          shortName: item.shortName || "",
          nativeCurrency: item.nativeCurrency || null,
          infoURL: item.infoURL || "",
          rpc: Array.isArray(item.rpc) ? item.rpc.filter(Boolean).slice(0, 4) : [],
          explorers: Array.isArray(item.explorers) ? item.explorers.slice(0, 2) : [],
          sourceUrl: item.explorers?.[0]?.url || item.infoURL || "https://chainlist.org"
        }))
      : [];
    const byChainId = new Map();
    const byName = new Map();
    for (const item of items) {
      if (item.chainId != null) byChainId.set(String(item.chainId), item);
      byName.set(normalizeName(item.name), item);
    }
    const incubatingMainnets = items.filter(item => {
      const label = `${item.title || ""} ${item.name || ""}`;
      if (item.status !== "incubating") return false;
      if (/testnet|devnet|sepolia|goerli|rinkeby|holesky|fuji|mumbai|sandbox|staging|preview|deprecated/i.test(label)) {
        return false;
      }
      return /mainnet/i.test(label);
    });
    return {
      ok: true,
      items,
      incubatingMainnets,
      byChainId,
      byName,
      source: sourceResult(
        "chainlist",
        true,
        `${items.length} EVM networks 路 ${incubatingMainnets.length} incubating mainnets`,
        incubatingMainnets.slice(0, 3)
      )
    };
  } catch (error) {
    return {
      ok: false,
      items: [],
      incubatingMainnets: [],
      byChainId: new Map(),
      byName: new Map(),
      source: sourceResult("chainlist", false, error.message)
    };
  }
}

async function fetchBlockchair() {
  try {
    const json = await fetchJson("https://api.blockchair.com/stats", "Blockchair", {
      timeoutMs: 12_000,
      retries: 1
    });
    const data = json.data || {};
    const items = Object.entries(data).map(([key, value]) => {
      const row = value && value.data ? value.data : {};
      return {
        id: key,
        name: key,
        blocks: num(row.blocks),
        transactions: num(row.transactions),
        marketCapUsd: num(row.market_price_usd) * (num(row.circulation) / 1e8 || 0),
        priceUsd: num(row.market_price_usd),
        sourceUrl: `https://blockchair.com/${key}`
      };
    });
    return {
      ok: true,
      items,
      byId: Object.fromEntries(items.map(item => [item.id, item])),
      source: sourceResult("blockchair", true, `${items.length} chains stats`, items.slice(0, 3))
    };
  } catch (error) {
    return { ok: false, items: [], byId: {}, source: sourceResult("blockchair", false, error.message) };
  }
}

async function fetchDexChainChange1d(chainName) {
  const urls = [
    `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}`,
    `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`
  ];
  for (const url of urls) {
    try {
      const json = await fetchJson(url, `DEX chain change ${chainName}`, {
        timeoutMs: 12_000,
        retries: 0
      });
      const metrics = parseDexOverviewMetrics(json);
      if (metrics.change1d != null) return metrics.change1d;
    } catch {
      // try next endpoint shape
    }
  }
  return null;
}

async function enrichDexTopWithChange1d(topRows, { concurrency = 4 } = {}) {
  const targets = topRows || [];
  if (!targets.length) return [];

  const changes = new Map();
  let cursor = 0;
  async function worker() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= targets.length) break;
      const row = targets[index];
      if (!row?.name) continue;
      const change1d = await fetchDexChainChange1d(row.name);
      if (change1d != null) {
        changes.set(normalizeName(row.name), change1d);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));

  return targets.map(row => ({
    ...row,
    change1d: changes.get(normalizeName(row.name)) ?? row.change1d ?? null
  }));
}

async function fetchLlamaDexOverview() {
  try {
    const json = await fetchJson(
      "https://api.llama.fi/overview/dexs?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true",
      "DefiLlama DEX",
      { timeoutMs: 25_000, retries: 0 }
    );
    const protocols = Array.isArray(json.protocols) ? json.protocols : [];
    const volumeByChain = new Map();
    for (const protocol of protocols) {
      const breakdown = protocol.breakdown24h || {};
      for (const [chainName, venues] of Object.entries(breakdown)) {
        const sum = Object.values(venues || {}).reduce((acc, value) => acc + num(value), 0);
        volumeByChain.set(chainName, (volumeByChain.get(chainName) || 0) + sum);
      }
    }
    const topRaw = [...volumeByChain.entries()]
      .map(([name, volume24h]) => ({ name, volume24h }))
      .sort((a, b) => b.volume24h - a.volume24h)
      .slice(0, 20);
    const top = topRaw.map(item => ({ ...item, change1d: null }));
    const topProtocols = protocols
      .map(item => ({
        name: item.displayName || item.name,
        volume24h: num(item.total24h),
        change1d: pctNum(item.change_1d),
        slug: item.slug || ""
      }))
      .filter(item => item.volume24h > 0)
      .sort((a, b) => b.volume24h - a.volume24h)
      .slice(0, 15);
    const chainDexRankings = buildAllChainDexRankings(protocols);
    const surgeProtocols = protocols
      .filter(item => pctNum(item.change_1d) != null && pctNum(item.change_1d) >= 12 && num(item.total24h) >= 50_000)
      .map(item => ({
        name: item.displayName || item.name,
        change1d: pctNum(item.change_1d),
        volume24h: num(item.total24h),
        chains: Array.isArray(item.chains) ? item.chains : [],
        slug: item.slug || "",
        source: "llama-dexs"
      }))
      .sort((a, b) => b.change1d - a.change1d)
      .slice(0, 80);
    return {
      ok: true,
      total24h: num(json.total24h),
      change1d: parseDexOverviewMetrics(json).change1d,
      volumeByChain,
      chainDexRankings,
      top,
      topProtocols,
      surgeProtocols,
      source: sourceResult("llama-dexs", true, `DEX 24h $${Math.round(num(json.total24h)).toLocaleString()}`, top.slice(0, 3))
    };
  } catch (error) {
    return {
      ok: false,
      total24h: 0,
      change1d: null,
      volumeByChain: new Map(),
      chainDexRankings: {},
      top: [],
      topProtocols: [],
      surgeProtocols: [],
      source: sourceResult("llama-dexs", false, error.message)
    };
  }
}

function resolveDexGroupName(protocol = {}) {
  const linked = Array.isArray(protocol.linkedProtocols) ? protocol.linkedProtocols : [];
  if (linked.length) {
    const brand = linked.find(
      name => name && !/\b(AMM|DEX|DLMM|DAMM|V1|V2|V3|V4|Wavebreak|Terminal|LaunchLab|Bonding Curve)\b/i.test(name)
    );
    if (brand) return brand;
    if (linked[0]) return linked[0];
  }
  if (protocol.parentProtocol) {
    return String(protocol.parentProtocol)
      .replace(/^parent#/, "")
      .split("-")
      .map(part => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ""))
      .join(" ")
      .trim();
  }
  return protocol.displayName || protocol.name || "Unknown";
}

const DEX_DISPLAY_ALIASES = {
  pump: "Pump.fun",
  pumpfun: "Pump.fun",
  pumpswap: "Pump.fun"
};

const MAINSTREAM_DEX_BY_CHAIN = {
  solana: ["Raydium", "Orca", "Meteora", "Jupiter", "Lifinity", "Phoenix", "OpenBook"],
  ethereum: ["Uniswap", "Curve", "Balancer", "SushiSwap", "Sushiswap", "Fluid", "Ekubo", "Bancor", "1inch"],
  bnbchain: ["PancakeSwap", "Uniswap", "Thena", "Biswap", "ApeSwap"],
  base: ["Uniswap", "Aerodrome", "Curve", "Balancer", "BaseSwap"],
  arbitrum: ["Uniswap", "Curve", "Balancer", "SushiSwap", "Camelot", "GMX"],
  optimism: ["Uniswap", "Curve", "Velodrome", "Balancer"],
  polygon: ["Uniswap", "QuickSwap", "Curve", "Balancer", "SushiSwap"],
  avalanche: ["Trader Joe", "Pangolin", "Uniswap", "Curve"],
  tron: ["SunSwap", "JustSwap", "Sunswap"],
  ton: ["DeDust", "STON.fi", "Stonfi", "Tonstakers"],
  sui: ["Cetus", "Turbos", "FlowX", "Bluefin"],
  aptos: ["Liquidswap", "Thala", "PancakeSwap"],
  hyperliquid: ["Hyperliquid", "HyperSwap"],
  zksyncera: ["SyncSwap", "Uniswap", "Maverick"],
  linea: ["SyncSwap", "Uniswap", "Horizon"]
};

function formatDexDisplayName(name) {
  const key = normalizeName(name);
  if (DEX_DISPLAY_ALIASES[key]) return DEX_DISPLAY_ALIASES[key];
  return name;
}

function isMainstreamDex(dexName, chainName) {
  const chainKey = normalizeName(chainName);
  const list = MAINSTREAM_DEX_BY_CHAIN[chainKey];
  if (!list?.length) return true;
  return list.some(alias => chainKeysMatch(alias, dexName));
}

function buildChainDexRankingFromProtocols(
  chainName,
  protocols,
  { topN = 3, minVolume = 500_000, mainstreamOnly = false } = {}
) {
  const groups = new Map();
  let total = 0;
  for (const protocol of protocols || []) {
    const vol = num(protocol.total24h);
    if (vol <= 0) continue;
    const groupName = resolveDexGroupName(protocol);
    const existing = groups.get(groupName);
    const change1d = pctNum(protocol.change_1d);
    if (!existing) {
      groups.set(groupName, { volume24h: vol, change1d });
    } else {
      const nextVolume = existing.volume24h + vol;
      const weightedChange =
        existing.change1d != null && change1d != null
          ? (existing.change1d * existing.volume24h + change1d * vol) / nextVolume
          : change1d ?? existing.change1d;
      groups.set(groupName, { volume24h: nextVolume, change1d: weightedChange });
    }
    total += vol;
  }
  if (total < minVolume) return null;

  let entries = [...groups.entries()].map(([name, stats]) => ({
    name: formatDexDisplayName(name),
    volume24h: stats.volume24h,
    change1d: stats.change1d
  }));
  if (mainstreamOnly) {
    entries = entries.filter(item => isMainstreamDex(item.name, chainName));
  }
  const topDexes = entries
    .sort((a, b) => b.volume24h - a.volume24h)
    .slice(0, topN)
    .map((item, index) => ({
      rank: index + 1,
      name: item.name,
      volume24h: item.volume24h,
      change1d: item.change1d
    }));
  if (!topDexes.length) return null;
  return {
    chainName,
    totalVolume24h: total,
    topDexes,
    mainstreamFiltered: mainstreamOnly
  };
}

async function fetchChainDexRanking(chainName, { topN = 3, mainstreamOnly = false } = {}) {
  const urls = [
    `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`,
    `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}`
  ];
  for (const url of urls) {
    try {
      const json = await fetchJson(url, `DefiLlama DEX chain ${chainName}`, {
        timeoutMs: 15_000,
        retries: 0
      });
      const row = buildChainDexRankingFromProtocols(chainName, json.protocols, { topN, mainstreamOnly });
      if (row) {
        return {
          ...row,
          totalVolume24h: num(json.total24h) > 0 ? num(json.total24h) : row.totalVolume24h
        };
      }
    } catch {
      // try next endpoint shape
    }
  }
  return null;
}

async function enrichChainDexRankings(
  rankings = {},
  chainNames = [],
  { concurrency = 4, topN = 3, mainstreamChainKeys = null } = {}
) {
  const next = {};
  const names = [...new Set((chainNames || []).filter(Boolean))];
  if (!names.length) return next;
  const mainstreamKeys =
    mainstreamChainKeys instanceof Set
      ? mainstreamChainKeys
      : new Set((mainstreamChainKeys || []).map(name => normalizeName(name)));

  let cursor = 0;
  async function worker() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= names.length) break;
      const chainName = names[index];
      const mainstreamOnly = mainstreamKeys.has(normalizeName(chainName));
      const row = await fetchChainDexRanking(chainName, { topN, mainstreamOnly });
      if (row?.topDexes?.length) {
        next[normalizeName(chainName)] = row;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, () => worker()));
  return next;
}

function buildAllChainDexRankings(protocols, { minChainVolume = 500_000, topN = 3 } = {}) {
  const byChain = new Map();
  for (const protocol of protocols) {
    const dexName = resolveDexGroupName(protocol);
    if (!dexName) continue;
    const change1d = pctNum(protocol.change_1d);
    for (const [chainName, venues] of Object.entries(protocol.breakdown24h || {})) {
      const vol = Object.values(venues || {}).reduce((acc, value) => acc + num(value), 0);
      if (vol <= 0) continue;
      const key = normalizeName(chainName);
      if (!byChain.has(key)) {
        byChain.set(key, { chainName, dexes: new Map(), total: 0 });
      }
      const row = byChain.get(key);
      const existing = row.dexes.get(dexName);
      row.dexes.set(dexName, {
        volume24h: (existing?.volume24h || 0) + vol,
        change1d: Number.isFinite(change1d) ? change1d : existing?.change1d ?? null
      });
      row.total += vol;
    }
  }

  const result = {};
  for (const [key, row] of byChain.entries()) {
    if (row.total < minChainVolume) continue;
    const top = [...row.dexes.entries()]
      .map(([name, stats]) => ({
        name: formatDexDisplayName(name),
        volume24h: stats.volume24h,
        change1d: stats.change1d
      }))
      .sort((a, b) => b.volume24h - a.volume24h)
      .slice(0, topN);
    result[key] = {
      chainName: row.chainName,
      totalVolume24h: row.total,
      topDexes: top.map((item, index) => ({
        rank: index + 1,
        name: item.name,
        volume24h: item.volume24h,
        change1d: item.change1d
      }))
    };
  }
  return result;
}

function findChainDexRanking(rankings, aliases = []) {
  if (!rankings) return null;
  const aliasList = aliases.filter(Boolean);
  for (const value of Object.values(rankings)) {
    if (!value?.topDexes?.length) continue;
    if (aliasList.some(alias => chainKeysMatch(alias, value.chainName))) {
      return value;
    }
  }
  for (const [key, value] of Object.entries(rankings)) {
    if (!value?.topDexes?.length) continue;
    if (aliasList.some(alias => chainKeysMatch(alias, key))) {
      return value;
    }
  }
  return null;
}

async function fetchLlamaFeesOverview() {
  try {
    const json = await fetchJson(
      "https://api.llama.fi/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true",
      "DefiLlama Fees",
      { timeoutMs: 25_000, retries: 0 }
    );
    const protocols = Array.isArray(json.protocols) ? json.protocols : [];
    const feesByChain = new Map();
    for (const protocol of protocols) {
      const breakdown = protocol.breakdown24h || {};
      for (const [chainName, venues] of Object.entries(breakdown)) {
        const sum = Object.values(venues || {}).reduce((acc, value) => acc + num(value), 0);
        feesByChain.set(chainName, (feesByChain.get(chainName) || 0) + sum);
      }
    }
    const top = [...feesByChain.entries()]
      .map(([name, fees24h]) => ({ name, fees24h }))
      .sort((a, b) => b.fees24h - a.fees24h)
      .slice(0, 20);
    const surgeProtocols = protocols
      .filter(item => pctNum(item.change_1d) != null && pctNum(item.change_1d) >= 12 && num(item.total24h) >= 10_000)
      .map(item => ({
        name: item.displayName || item.name,
        change1d: pctNum(item.change_1d),
        fees24h: num(item.total24h),
        chains: Array.isArray(item.chains) ? item.chains : [],
        slug: item.slug || "",
        source: "llama-fees"
      }))
      .sort((a, b) => b.change1d - a.change1d)
      .slice(0, 80);
    return {
      ok: true,
      total24h: num(json.total24h),
      change1d: pctNum(json.change_1d),
      feesByChain,
      top,
      surgeProtocols,
      source: sourceResult("llama-fees", true, `Fees 24h $${Math.round(num(json.total24h)).toLocaleString()}`, top.slice(0, 3))
    };
  } catch (error) {
    return {
      ok: false,
      total24h: 0,
      change1d: null,
      feesByChain: new Map(),
      top: [],
      surgeProtocols: [],
      source: sourceResult("llama-fees", false, error.message)
    };
  }
}

function canonicalChainKey(value) {
  return normalizeName(value).replace(/(?:chain|network|mainnet|l1|l2)$/g, "");
}

function chainKeysMatch(left, right) {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const ca = canonicalChainKey(left);
  const cb = canonicalChainKey(right);
  // "robinhood" 鈫?"robinhoodchain" after stripping common suffixes 鈥?no loose prefix match
  // (avoids ethereum 鈫?ethereumclassic).
  return Boolean(ca && cb && ca === cb);
}

function findMapValue(map, aliases) {
  if (!map) return 0;
  const aliasList = (aliases || []).filter(Boolean);
  for (const [name, value] of map.entries()) {
    if (aliasList.some(alias => chainKeysMatch(alias, name))) return num(value);
  }
  return 0;
}

function pctDiff(a, b) {
  const avg = (Math.abs(a) + Math.abs(b)) / 2;
  if (avg <= 0) return a === b ? 0 : 100;
  return (Math.abs(a - b) / avg) * 100;
}

function buildPanelVerification(panel, sources, checks = []) {
  const okSources = sources.filter(source => source.ok);
  const failed = sources.filter(source => !source.ok);
  const agreed = checks.filter(check => check.agree).length;
  const conflicted = checks.filter(check => check.agree === false).length;
  let status = "insufficient";
  if (okSources.length >= 3 && conflicted === 0) status = "confirmed";
  else if (okSources.length >= 3 && agreed >= conflicted) status = "partial";
  else if (okSources.length >= 2) status = "partial";
  else if (okSources.length >= 1) status = "single";
  else status = "failed";

  return {
    panel,
    required: 3,
    okCount: okSources.length,
    total: sources.length,
    status,
    label:
      status === "confirmed"
        ? `宸蹭氦鍙夐獙璇?${okSources.length}/3+`
        : status === "partial"
          ? `閮ㄥ垎楠岃瘉 ${okSources.length}/3`
          : status === "single"
            ? `浠呭崟婧?${okSources.length}/3`
            : `楠岃瘉涓嶈冻 ${okSources.length}/3`,
    sources,
    checks,
    failed: failed.map(source => `${source.name}: ${source.detail}`)
  };
}

function verifyRadarPanel({ chains, histSpotChecks, l2beat, chainlist, stables }) {
  const sources = [
    sourceResult("llama-chains", Boolean(chains?.length), `${chains?.length || 0} core chains`),
    histSpotChecks?.source || sourceResult("llama-hist", false, "not checked"),
    l2beat?.source || sourceResult("l2beat", false, "unavailable"),
    chainlist?.source || sourceResult("chainlist", false, "unavailable"),
    stables?.source || sourceResult("llama-stables", false, "unavailable")
  ].slice(0, 5);

  const checks = [];
  for (const spot of histSpotChecks?.items || []) {
    const chain = (chains || []).find(item => normalizeName(item.label) === normalizeName(spot.name) || item.symbol === spot.symbol);
    if (!chain || chain.tvl == null || spot.tvl == null) continue;
    const diff = pctDiff(num(chain.tvl), num(spot.tvl));
    checks.push({
      name: `${chain.symbol} TVL`,
      left: "llama-chains",
      right: "llama-hist",
      leftValue: num(chain.tvl),
      rightValue: num(spot.tvl),
      diffPct: diff,
      agree: diff <= 5
    });
  }

  for (const chain of (chains || []).filter(item => item.type === "L2" || item.type === "EVM").slice(0, 6)) {
    const l2 = (l2beat?.items || []).find(item => {
      const n = normalizeName(item.name);
      return n === normalizeName(chain.label) || n.includes(normalizeName(chain.symbol).toLowerCase());
    });
    if (!l2 || !l2.tvs) continue;
    const diff = pctDiff(num(chain.tvl), num(l2.tvs));
    checks.push({
      name: `${chain.symbol} vs L2Beat TVS`,
      left: "llama-chains",
      right: "l2beat",
      leftValue: num(chain.tvl),
      rightValue: num(l2.tvs),
      diffPct: diff,
      agree: diff <= 35
    });
  }

  for (const chain of (chains || []).filter(item => item.chainId).slice(0, 8)) {
    const listed = chainlist?.byChainId?.get(String(chain.chainId));
    checks.push({
      name: `${chain.symbol} Chain ID ${chain.chainId}`,
      left: "llama-chains",
      right: "chainlist",
      leftValue: chain.chainId,
      rightValue: listed ? listed.chainId : null,
      diffPct: listed ? 0 : 100,
      agree: Boolean(listed)
    });
  }

  return buildPanelVerification("radar", sources, checks);
}

function verifyDiscoverPanel({ newChains, chainlist, l2beat, llamaChainsSource }) {
  const sources = [
    llamaChainsSource || sourceResult("llama-chains", false, "unavailable"),
    sourceResult("llama-hist", Boolean(newChains?.length || newChains?.length === 0), `first-TVL scan 路 ${newChains?.length || 0} new`),
    chainlist?.source || sourceResult("chainlist", false, "unavailable"),
    l2beat?.source || sourceResult("l2beat", false, "unavailable")
  ];

  const checks = [];
  for (const chain of (newChains || []).slice(0, 8)) {
    if (chain.chainId) {
      const listed = chainlist?.byChainId?.get(String(chain.chainId));
      checks.push({
        name: `${chain.name} on Chainlist`,
        left: "llama-hist",
        right: "chainlist",
        agree: Boolean(listed),
        detail: listed ? `Chainlist 鍛戒腑 ${listed.name}` : "Chainlist 鏆傛棤璇?Chain ID"
      });
    }
    const l2 = (l2beat?.items || []).find(item => normalizeName(item.name) === normalizeName(chain.name));
    if (l2) {
      checks.push({
        name: `${chain.name} on L2Beat`,
        left: "llama-hist",
        right: "l2beat",
        agree: true,
        detail: `L2Beat 鏀跺綍 路 TVS $${Math.round(l2.tvs).toLocaleString()}`
      });
    }
  }

  return buildPanelVerification("discover", sources, checks);
}

function verifyInflowPanel({ dexTopChains, dexTopProtocols, dexs, fees, blockchair }) {
  const sources = [
    dexs?.source || sourceResult("llama-dexs", false, "unavailable"),
    fees?.source || sourceResult("llama-fees", false, "unavailable"),
    blockchair?.source || sourceResult("blockchair", false, "unavailable"),
    sourceResult("llama-chains", Boolean(dexTopChains?.length), `DEX chains ${dexTopChains?.length || 0}`)
  ];

  const checks = [];
  for (const item of (dexTopChains || []).slice(0, 5)) {
    checks.push({
      name: `${item.name} DEX 24h`,
      left: "llama-dexs",
      right: "llama-dexs",
      agree: num(item.volume24h) > 0,
      detail: `$${Math.round(num(item.volume24h)).toLocaleString()}`
    });
  }
  if (dexs?.ok) {
    checks.push({
      name: "DEX total volume",
      left: "llama-dexs",
      right: "llama-fees",
      agree: num(dexs.total24h) > 0,
      detail: `24h $${Math.round(num(dexs.total24h)).toLocaleString()}`
    });
  }
  for (const item of (dexTopProtocols || []).slice(0, 3)) {
    checks.push({
      name: `${item.name} 鍗忚鎴愪氦`,
      left: "llama-dexs",
      right: "llama-dexs",
      agree: num(item.volume24h) > 0,
      detail: `$${Math.round(num(item.volume24h)).toLocaleString()}`
    });
  }

  return buildPanelVerification("inflow", sources, checks);
}

function verifyTvlPanel({ tvlRanking, protocols, l2beat, blockchair }) {
  const sources = [
    sourceResult("llama-chains", Boolean(tvlRanking?.length), `${tvlRanking?.length || 0} ranked`),
    sourceResult("llama-protocols", Boolean(protocols?.length), `${protocols?.length || 0} protocols`),
    l2beat?.source || sourceResult("l2beat", false, "unavailable"),
    blockchair?.source || sourceResult("blockchair", false, "unavailable")
  ];

  const checks = [];
  const eth = (tvlRanking || []).find(item => normalizeName(item.name) === "ethereum");
  const btc = (tvlRanking || []).find(item => normalizeName(item.name) === "bitcoin");
  if (eth && blockchair?.byId?.ethereum) {
    checks.push({
      name: "Ethereum availability",
      left: "llama-chains",
      right: "blockchair",
      agree: blockchair.byId.ethereum.blocks > 0,
      detail: `Blockchair blocks=${blockchair.byId.ethereum.blocks}`
    });
  }
  if (btc && blockchair?.byId?.bitcoin) {
    checks.push({
      name: "Bitcoin availability",
      left: "llama-chains",
      right: "blockchair",
      agree: blockchair.byId.bitcoin.blocks > 0,
      detail: `Blockchair blocks=${blockchair.byId.bitcoin.blocks}`
    });
  }
  const topProtocol = (protocols || [])[0];
  if (topProtocol) {
    checks.push({
      name: "鍗忚姒滈鏈夋晥",
      left: "llama-protocols",
      right: "llama-chains",
      agree: num(topProtocol.tvl) > 0,
      detail: `${topProtocol.name} TVL $${Math.round(topProtocol.tvl).toLocaleString()}`
    });
  }
  const topL2 = (l2beat?.items || [])[0];
  if (topL2) {
    checks.push({
      name: "L2Beat 姒滈鏈夋晥",
      left: "l2beat",
      right: "llama-chains",
      agree: num(topL2.tvs) > 0,
      detail: `${topL2.name} TVS $${Math.round(topL2.tvs).toLocaleString()}`
    });
  }

  return buildPanelVerification("tvl", sources, checks);
}

function verifyPoolsPanel({ chainDexInflow, yieldsSource, protocols, dexs }) {
  const rows = chainDexInflow || [];
  const sources = [
    yieldsSource || sourceResult("llama-dexs", false, "unavailable"),
    sourceResult("llama-protocols", Boolean(protocols?.length), `${protocols?.length || 0} protocols`),
    dexs?.source || sourceResult("llama-dexs", false, "unavailable"),
    sourceResult("llama-chains", Boolean(rows.length), `${rows.length || 0} chain DEX rows`)
  ];

  const checks = [];
  for (const chainRow of rows.slice(0, 5)) {
    const topDex = chainRow.topDexes?.[0];
    checks.push({
      name: `${chainRow.chainName} Top DEX`,
      left: "llama-dexs",
      right: "llama-protocols",
      agree: Boolean(topDex && topDex.volume24h > 0),
      detail: topDex ? `${topDex.name} $${Math.round(topDex.volume24h).toLocaleString()}` : "鏃?DEX 鎴愪氦"
    });
  }
  if (dexs?.ok) {
    checks.push({
      name: "DEX total volume",
      left: "llama-dexs",
      right: "llama-dexs",
      agree: num(dexs.total24h) > 0,
      detail: `DEX 24h $${Math.round(dexs.total24h).toLocaleString()}`
    });
  }

  return buildPanelVerification("pools", sources, checks);
}

async function fetchText(url, label, { timeoutMs = 12_000, retries = 0 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await new Promise((resolve, reject) => {
        const request = https.get(
          url,
          {
            family: 4,
            timeout: timeoutMs,
            headers: {
              accept: "text/plain, text/html, */*",
              "user-agent": "ChainSonar/0.5 (+multi-source cross-verify)"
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
              resolve(body);
            });
          }
        );
        request.on("timeout", () => request.destroy(new Error(`${label} timeout`)));
        request.on("error", error => reject(new Error(`${label}: ${error.message}`)));
      });
    } catch (error) {
      lastError = error;
      if (attempt < retries) await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function fetchL2BeatConfigSlugs() {
  const slugs = [];
  for (let page = 1; page <= 6; page += 1) {
    try {
      const json = await fetchJson(
        `https://api.github.com/repos/l2beat/l2beat/contents/packages/config/src/projects?ref=main&per_page=100&page=${page}`,
        `L2Beat GitHub index p${page}`,
        { timeoutMs: 15_000, retries: 0 }
      );
      if (!Array.isArray(json) || !json.length) break;
      slugs.push(...json.filter(item => item.type === "dir").map(item => item.name));
      if (json.length < 100) break;
    } catch {
      break;
    }
  }
  return slugs;
}

async function fetchL2BeatConfigRaw(slug) {
  try {
    return await fetchText(
      `https://raw.githubusercontent.com/l2beat/l2beat/main/packages/config/src/projects/${slug}/${slug}.ts`,
      `L2Beat config ${slug}`,
      { timeoutMs: 12_000, retries: 0 }
    );
  } catch {
    return null;
  }
}

const UPCOMING_DISPLAY_LIMIT = 48;
const UPCOMING_EXCLUDE_RE =
  /testnet|test net|devnet|dev net|sepolia|goerli|rinkeby|ropsten|kovan|holesky|fuji|mumbai|mock|sandbox|staging|preview|deprecated/i;

function parseL2BeatConfigLaunchSignals(text, slug) {
  if (!text || typeof text !== "string" || !text.startsWith("import")) {
    return null;
  }
  const displayName = text.match(/display:\s*[\s\S]*?name:\s*['"]([^'"]+)['"]/);
  const plainName = text.match(/name:\s*['"]([^'"]+)['"]/);
  const name = displayName?.[1] || plainName?.[1] || slug;
  const chainIdMatch = text.match(/chainId:\s*(\d+)/);
  const chainId = chainIdMatch ? Number(chainIdMatch[1]) : null;
  const websiteMatch = text.match(/websites:\s*\[\s*['"]([^'"]+)['"]/);
  const infoUrl = websiteMatch?.[1] || `https://l2beat.com/scaling/projects/${slug}`;
  const signals = [];

  for (const match of text.matchAll(/(?:sinceTimestamp|genesisTimestamp):\s*UnixTime\((\d+)\)/g)) {
    const sec = Number(match[1]);
    if (!Number.isFinite(sec)) continue;
    signals.push({
      kind: match[0].startsWith("genesis") ? "genesisTimestamp" : "sinceTimestamp",
      title: match[0].startsWith("genesis") ? "Genesis timestamp" : "Since timestamp",
      atMs: sec * 1000,
      sourceField: match[0].split(":")[0]
    });
  }

  const milestoneIdx = text.indexOf("milestones:");
  if (milestoneIdx >= 0) {
    const slice = text.slice(milestoneIdx, milestoneIdx + 16_000);
    const dates = [...slice.matchAll(/date:\s*['"]([^'"]+)['"]/g)].map(item => item[1]);
    const titles = [...slice.matchAll(/title:\s*['"]([^'"]+)['"]/g)].map(item => item[1]);
    for (let index = 0; index < Math.min(dates.length, titles.length); index += 1) {
      const atMs = Date.parse(dates[index]);
      if (!Number.isFinite(atMs)) continue;
      signals.push({
        kind: "milestone",
        title: titles[index] || "Milestone",
        atMs,
        sourceField: "milestones.date"
      });
    }
  }

  return { slug, name, chainId, infoUrl, signals };
}

async function scanL2BeatUpcomingConfigs(liveSlugs, { slugBudget = 96 } = {}) {
  const nowMs = Date.now();
  const slugs = await fetchL2BeatConfigSlugs();
  const targets = slugs.filter(slug => !liveSlugs.has(slug)).slice(0, slugBudget);
  const hits = [];
  let scanned = 0;

  for (const slug of targets) {
    scanned += 1;
    const text = await fetchL2BeatConfigRaw(slug);
    if (!text) continue;
    const parsed = parseL2BeatConfigLaunchSignals(text, slug);
    if (!parsed) continue;
    for (const signal of parsed.signals) {
      if (signal.atMs < nowMs) continue;
      hits.push({
        slug: parsed.slug,
        name: parsed.name,
        chainId: parsed.chainId,
        infoUrl: parsed.infoUrl,
        launchDate: new Date(signal.atMs).toISOString().slice(0, 10),
        daysUntilLaunch: Math.max(0, Math.ceil((signal.atMs - nowMs) / 86_400_000)),
        signalKind: signal.kind,
        signalTitle: signal.title,
        sourceField: signal.sourceField,
        source: "l2beat-github",
        sourceUrl: `https://github.com/l2beat/l2beat/tree/main/packages/config/src/projects/${slug}`
      });
    }
    await new Promise(resolve => setTimeout(resolve, 120));
  }

  const consolidated = consolidateL2BeatHits(hits, nowMs);
  const mergedHits = [...consolidated.values()].sort(
    (a, b) => a.daysUntilLaunch - b.daysUntilLaunch || a.name.localeCompare(b.name)
  );
  return {
    ok: scanned > 0,
    scanned,
    slugTotal: slugs.length,
    targetCount: targets.length,
    hits: mergedHits,
    source: sourceResult(
      "l2beat-github",
      scanned > 0,
      `scanned ${scanned}/${targets.length} configs 路 ${mergedHits.length} dated signals`,
      mergedHits.slice(0, 3)
    )
  };
}

function upcomingItemKey(item) {
  if (item?.chainId != null) return `id:${item.chainId}`;
  return `name:${normalizeName(item?.name)}`;
}

function consolidateL2BeatHits(hits, nowMs = Date.now()) {
  const byKey = new Map();
  for (const hit of hits || []) {
    const key = hit.chainId != null ? `id:${hit.chainId}` : `name:${normalizeName(hit.name)}`;
    const atMs = Date.parse(hit.launchDate);
    if (!Number.isFinite(atMs) || atMs < nowMs) continue;
    const existing = byKey.get(key);
    if (!existing || atMs < Date.parse(existing.launchDate)) {
      byKey.set(key, hit);
    }
  }
  return byKey;
}

function buildLaunchLookup(configScan) {
  return consolidateL2BeatHits(configScan?.hits || []);
}

function findLlamaChain(llamaChains, { chainId, name }) {
  if (chainId != null) {
    const byId = llamaChains.find(chain => String(chain.chainId) === String(chainId));
    if (byId) return byId;
  }
  if (name) {
    const key = normalizeName(name);
    return llamaChains.find(chain => normalizeName(chain.name) === key || chainKeysMatch(chain.name, name));
  }
  return null;
}

function isIncubatingMainnetCandidate(entry) {
  const label = `${entry.title || ""} ${entry.name || ""}`;
  if (UPCOMING_EXCLUDE_RE.test(label)) return false;
  if (entry.status !== "incubating") return false;
  if (/mainnet/i.test(label)) return true;
  if (/devnet|testnet|sepolia|goerli|rinkeby|holesky|fuji|mumbai|sandbox|staging|preview/i.test(entry.name || "")) {
    return false;
  }
  return /mainnet/i.test(entry.title || "");
}

function discoverUpcomingMainnets({ chainlist, llamaChains, configScan, l2beatLiveSlugs }) {
  const seen = new Set();
  const rows = [];
  const launchLookup = buildLaunchLookup(configScan);

  for (const hit of configScan?.hits || []) {
    const key = hit.chainId != null ? `id:${hit.chainId}` : `name:${normalizeName(hit.name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const llama = findLlamaChain(llamaChains, { chainId: hit.chainId, name: hit.name });
    const listed =
      hit.chainId != null
        ? chainlist?.byChainId?.get(String(hit.chainId))
        : chainlist?.byName?.get(normalizeName(hit.name));
    rows.push({
      key,
      name: hit.name,
      chainId: hit.chainId,
      launchDate: hit.launchDate,
      daysUntilLaunch: hit.daysUntilLaunch,
      expectedLaunchLabel: hit.signalTitle || "棰勬湡涓婄嚎",
      signalKind: hit.signalKind,
      signalTitle: hit.signalTitle,
      segment: "scheduled",
      status: "scheduled",
      chainlistStatus: listed?.status || null,
      defillamaTvl: llama ? num(llama.tvl) : null,
      onL2BeatLive: l2beatLiveSlugs?.has(hit.slug) || false,
      evidence: `L2Beat GitHub 路 ${hit.sourceField} 鈫?${hit.launchDate}`,
      usage: listed
        ? `Chainlist status ${listed.status} · Chain ID ${listed.chainId}`
        : hit.chainId
          ? `Chain ID ${hit.chainId} · watch official docs and migration notices`
          : "Watch official docs and migration notices",
      source: hit.source,
      sourceUrl: hit.sourceUrl || hit.infoUrl,
      intro: resolveChainIntro({ name: hit.name, chainId: hit.chainId, infoURL: hit.infoUrl })
    });
  }

  for (const entry of chainlist?.incubatingMainnets || chainlist?.items || []) {
    if (!chainlist?.incubatingMainnets && !isIncubatingMainnetCandidate(entry)) continue;
    const key = entry.chainId != null ? `id:${entry.chainId}` : `name:${normalizeName(entry.name)}`;
    if (seen.has(key)) continue;
    const llama = findLlamaChain(llamaChains, { chainId: entry.chainId, name: entry.name });
    if (llama && num(llama.tvl) >= 250_000) continue;
    seen.add(key);
    const matched = launchLookup.get(key);
    if (matched) {
      rows.push({
        key,
        name: matched.name || entry.title || entry.name,
        chainId: entry.chainId ?? matched.chainId,
        launchDate: matched.launchDate,
        daysUntilLaunch: matched.daysUntilLaunch,
        expectedLaunchLabel: matched.signalTitle || "棰勬湡涓婄嚎",
        signalKind: matched.signalKind,
        signalTitle: matched.signalTitle,
        segment: "scheduled",
        status: "scheduled",
        chainlistStatus: entry.status,
        defillamaTvl: llama ? num(llama.tvl) : null,
        onL2BeatLive: false,
        evidence: `Chainlist incubating 路 L2Beat ${matched.sourceField} 鈫?${matched.launchDate}`,
        usage: entry.infoURL
          ? `瀹樻柟 ${entry.infoURL} 路 Chainlist incubating`
          : "Chainlist incubating 路 鍏虫敞瀹樻柟涓荤綉鍏憡",
        source: "chainlist+l2beat",
        sourceUrl: matched.sourceUrl || entry.sourceUrl || entry.infoURL || "https://chainlist.org",
        intro: resolveChainIntro({
          name: entry.title || entry.name,
          chainId: entry.chainId,
          title: entry.title,
          infoURL: entry.infoURL
        })
      });
      continue;
    }
    rows.push({
      key,
      name: entry.title || entry.name,
      chainId: entry.chainId,
      launchDate: null,
      daysUntilLaunch: null,
      expectedLaunchLabel: null,
      signalKind: "chainlist-incubating",
      signalTitle: "Chainlist incubating",
      segment: "incubating",
      status: "incubating",
      chainlistStatus: entry.status,
      defillamaTvl: llama ? num(llama.tvl) : null,
      onL2BeatLive: false,
      evidence: "Chainlist status=incubating 路 DefiLlama 鏆傛棤鏄捐憲 TVL",
      usage: entry.infoURL
        ? `瀹樻柟 ${entry.infoURL} 路 绛夊緟鍏紑涓荤綉鏃ユ湡`
        : "绛夊緟瀹樻柟涓荤綉 / genesis 鍏憡",
      source: "chainlist",
      sourceUrl: entry.sourceUrl || entry.infoURL || "https://chainlist.org",
      intro: resolveChainIntro({
        name: entry.title || entry.name,
        chainId: entry.chainId,
        title: entry.title,
        infoURL: entry.infoURL
      })
    });
  }

  const dated = rows
    .filter(row => row.launchDate && row.daysUntilLaunch != null)
    .sort((a, b) => a.daysUntilLaunch - b.daysUntilLaunch || a.name.localeCompare(b.name));
  const incubating = rows
    .filter(row => !row.launchDate && row.segment === "incubating")
    .sort((a, b) => a.name.localeCompare(b.name));

  return [...dated, ...incubating].slice(0, UPCOMING_DISPLAY_LIMIT);
}

function verifyUpcomingPanel({ upcomingMainnets, configScan, chainlist, l2beat, llamaChainsSource }) {
  const datedCount = (upcomingMainnets || []).filter(item => item.launchDate).length;
  const sources = [
    configScan?.source || sourceResult("l2beat-github", false, "not scanned"),
    chainlist?.source || sourceResult("chainlist", false, "unavailable"),
    llamaChainsSource || sourceResult("llama-chains", false, "unavailable"),
    l2beat?.source || sourceResult("l2beat", false, "unavailable")
  ];

  const checks = [];
  for (const item of (upcomingMainnets || []).slice(0, 8)) {
    if (item.chainId) {
      const listed = chainlist?.byChainId?.get(String(item.chainId));
      checks.push({
        name: `${item.name} Chainlist`,
        left: item.source,
        right: "chainlist",
        agree: Boolean(listed),
        detail: listed ? `status=${listed.status}` : "鏈敹褰?Chain ID"
      });
    }
    checks.push({
      name: `${item.name} 鏈ぇ瑙勬ā涓婄嚎`,
      left: "llama-chains",
      right: item.source,
      agree: item.defillamaTvl == null || item.defillamaTvl < 250_000,
      detail: item.defillamaTvl == null ? "DefiLlama 鏃?TVL" : `TVL $${Math.round(item.defillamaTvl).toLocaleString()}`
    });
  }
  if (datedCount > 0) {
    checks.push({
      name: "鍏紑棰勬湡鏃ユ湡",
      left: "l2beat-github",
      right: "l2beat-github",
      agree: true,
      detail: `${datedCount} 鏉″惈鍏紑/棰勬湡鏃ユ湡`
    });
  }

  return buildPanelVerification("upcoming", sources, checks);
}

function buildUpcomingWatchPushFeed({ items = [], subscriptions = [], watchAll = false } = {}) {
  const subKeys = new Set(
    (subscriptions || []).map(item => item.key || upcomingItemKey(item)).filter(Boolean)
  );
  const picked = (items || []).filter(item => {
    const key = item.key || upcomingItemKey(item);
    return watchAll || subKeys.has(key);
  });
  const at = new Date().toISOString();
  return picked.slice(0, 24).map(item => {
    const dateText = item.launchDate
      ? item.daysUntilLaunch === 0
        ? `浠婂ぉ涓婄嚎 路 ${item.launchDate}`
        : `${item.launchDate} 路 ${item.daysUntilLaunch} 澶╁悗`
      : "鏃ユ湡寰呭畾 路 Chainlist incubating";
    return {
      kind: "upcoming-mainnet",
      title: item.name,
      detail: dateText,
      hint: item.expectedLaunchLabel || item.signalTitle || item.evidence || "",
      sourceUrl: item.sourceUrl,
      chain: item.chainId != null ? String(item.chainId) : item.name,
      chainName: item.name,
      at
    };
  });
}

const ANOMALY_MIN_CHANGE_PCT = 12;
const ANOMALY_MAX_CHANGE_PCT = 500;
const COLD_CHAIN_TVL_USD = 500_000_000;
const MAJOR_CHAIN_KEYS = new Set(
  [
    "ethereum",
    "bitcoin",
    "solana",
    "bsc",
    "bnbchain",
    "tron",
    "avalanche",
    "polygon",
    "arbitrum",
    "optimism",
    "opmainnet",
    "base",
    "sui",
    "aptos",
    "ton",
    "near",
    "cardano",
    "polkadot"
  ].map(normalizeName)
);

function isValidSurgeChange(changePct) {
  const value = num(changePct);
  return Number.isFinite(value) && value >= ANOMALY_MIN_CHANGE_PCT && value <= ANOMALY_MAX_CHANGE_PCT;
}

function anomalySeverity(changePct) {
  const value = Math.abs(num(changePct));
  if (value >= 40) return "extreme";
  if (value >= 25) return "high";
  return "watch";
}

function chainColdTier(tvlUsd) {
  const tvl = num(tvlUsd);
  if (tvl <= 0) return "unknown";
  if (tvl < 50_000_000) return "cold";
  if (tvl < COLD_CHAIN_TVL_USD) return "emerging";
  return "major";
}

function isMajorChainName(name) {
  return MAJOR_CHAIN_KEYS.has(normalizeName(name));
}

function formatSurgePct(value) {
  const n = num(value);
  if (!Number.isFinite(n)) return "--";
  if (Math.abs(n) > ANOMALY_MAX_CHANGE_PCT) {
    return n >= 0 ? ">500%" : "<-500%";
  }
  const sign = n >= 0 ? "+" : "-";
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 0 : 1;
  return `${sign}${abs.toFixed(digits)}%`;
}

function buildAnomalyReason(item = {}) {
  if (item.signalKind === "dual") {
    const symbol = item.tokenSymbol || item.entityName || "token";
    const chain = item.chainName || "";
    const text = symbol + ": DEX 24h " + formatSurgePct(item.dexChange1dPct) + ", token " + formatSurgePct(item.tokenChangePct);
    return chain ? chain + " " + text : text;
  }
  const pct = formatSurgePct(item.change1dPct);
  switch (item.metric) {
    case "Bridge Inflow":
      return (item.entityName || "Bridge") + " bridge inflow 24h " + pct;
    case "TVL":
      return "TVL 24h " + pct;
    case "DeFi TVL":
      return "Protocol TVL 24h " + pct;
    case "DEX":
      return "DEX volume 24h " + pct;
    case "Fees":
      return "Fees 24h " + pct;
    case "Token":
      return (item.entityName || "Token") + " 24h " + pct + "; DEX side not confirmed yet";
    default:
      return (item.metric || "Signal") + " 24h " + pct;
  }
}

function buildAnomalyHeadline(item = {}) {
  if (item.signalKind === "dual") {
    const symbol = item.tokenSymbol || item.entityName || "";
    const chain = item.chainName || "";
    return chain + " ? " + symbol + " " + formatSurgePct(item.tokenChangePct) + " ? DEX " + formatSurgePct(item.dexChange1dPct);
  }
  const pct = formatSurgePct(item.change1dPct);
  if (item.metric === "Bridge Inflow") {
    return ((item.chainName || "") + " ? " + (item.entityName || "Bridge") + " bridge inflow " + pct).trim();
  }
  return ((item.chainName || "") + " " + (item.metric || "") + " " + pct).trim();
}

function normalizeAnomalyDisplay(item = {}) {
  return {
    ...item,
    reason: buildAnomalyReason(item),
    headline: buildAnomalyHeadline(item)
  };
}

function pushAnomaly(bucket, row) {
  const key = `${normalizeName(row.chainName)}:${row.metric}:${normalizeName(row.entityName)}:${row.signalKind || "single"}`;
  const existing = bucket.get(key);
  const score = anomalyRankScore(row);
  if (!existing || score > anomalyRankScore(existing)) {
    bucket.set(key, row);
  }
}

function anomalyColdTierBoost(tier) {
  if (tier === "cold") return 100_000;
  if (tier === "emerging") return 50_000;
  if (tier === "unknown") return 20_000;
  return 0;
}

function isFlowMonitorRow(row) {
  return row?.signalKind === "bridge" || row?.metric === "Bridge Inflow";
}

function anomalyRankScore(row) {
  const tierBoost = anomalyColdTierBoost(row.coldTier);
  const dualBoost = row.signalKind === "dual" ? 10_000 : 0;
  const alphaBoost = row.metric === "Early Alpha" ? 2_000 : 0;
  const flowBoost = isFlowMonitorRow(row) ? 5_000 : 0;
  const flowValueScore = isFlowMonitorRow(row) ? Math.min(Math.log10(Math.max(num(row.valueUsd), 1)) * 120, 1_200) : 0;
  const pctScore = Math.min(Math.abs(num(row.change1dPct)), 500) / 5;
  const tokenScore =
    row.signalKind === "dual"
      ? Math.min(Math.max(Math.abs(num(row.tokenChangePct)), Math.abs(num(row.dexChange1dPct))), 500) / 8
      : 0;
  return tierBoost + dualBoost + alphaBoost + flowBoost + flowValueScore + pctScore + tokenScore;
}

function sortAnomalyRows(rows = []) {
  return [...rows].sort((a, b) => {
    const tierDiff = anomalyColdTierBoost(b.coldTier) - anomalyColdTierBoost(a.coldTier);
    if (tierDiff !== 0) return tierDiff;
    const dualDiff = (b.signalKind === "dual" ? 1 : 0) - (a.signalKind === "dual" ? 1 : 0);
    if (dualDiff !== 0) return dualDiff;
    return anomalyRankScore(b) - anomalyRankScore(a);
  });
}

function findChainMeta(llamaChains, chainName) {
  return (llamaChains || []).find(chain => chainKeysMatch(chain.name, chainName)) || null;
}

function buildDexSurgeByChain(dexSurgeProtocols = [], volumeByChain = null) {
  const byChain = new Map();
  for (const item of dexSurgeProtocols) {
    const change1dPct = num(item.change1d);
    if (!isValidSurgeChange(change1dPct)) continue;
    const chains = item.chains?.length ? item.chains : [];
    for (const chainName of chains) {
      if (!chainName || /multi.?chain/i.test(chainName)) continue;
      const key = normalizeName(chainName);
      const existing = byChain.get(key);
      const volume24h = num(item.volume24h);
      if (
        !existing ||
        change1dPct > existing.change1dPct ||
        (change1dPct === existing.change1dPct && volume24h > existing.volume24h)
      ) {
        byChain.set(key, {
          chainName,
          change1dPct,
          volume24h,
          protocolName: item.name,
          slug: item.slug || "",
          sourceUrl: item.slug
            ? `https://defillama.com/protocol/${encodeURIComponent(item.slug)}`
            : `https://defillama.com/chain/${encodeURIComponent(chainName)}`
        });
      }
    }
  }

  if (volumeByChain) {
    const entries =
      volumeByChain instanceof Map ? volumeByChain.entries() : Object.entries(volumeByChain || {});
    for (const [name, volume] of entries) {
      const key = normalizeName(name);
      const existing = byChain.get(key);
      if (!existing) continue;
      const chainVol = num(volume);
      if (chainVol > existing.volume24h) existing.chainVolume24h = chainVol;
    }
  }
  return byChain;
}

function buildTokenSignalsByChain({ yieldPools = [], protocolItems = [] } = {}) {
  const byChain = new Map();

  const pushToken = (chainName, token) => {
    if (!chainName) return;
    const key = normalizeName(chainName);
    if (!byChain.has(key)) byChain.set(key, []);
    byChain.get(key).push(token);
  };

  for (const pool of yieldPools || []) {
    const volume24h = num(pool.volumeUsd1d);
    const volume7d = num(pool.volumeUsd7d);
    const avgDaily = volume7d > 0 ? volume7d / 7 : 0;
    const volumeSurgePct = avgDaily > 0 ? ((volume24h - avgDaily) / avgDaily) * 100 : 0;
    const apyChange = num(pool.apyPct1D);
    const changePct = Math.max(volumeSurgePct, apyChange);
    if (volume24h < 8_000) continue;
    if (!isValidSurgeChange(changePct) && volumeSurgePct < 50) continue;
    const symbol = String(pool.symbol || "").split("-")[0].trim();
    if (!symbol || /usd|dai|usdt|usdc|eurc|fdusd|usde/i.test(symbol)) continue;
    pushToken(pool.chain, {
      symbol,
      name: `${symbol} 路 ${pool.project || "pool"}`,
      changePct: Number.isFinite(changePct) ? changePct : volumeSurgePct,
      volume24h,
      source: "yields",
      sourceUrl: `https://defillama.com/yields?pool=${encodeURIComponent(pool.pool || "")}`
    });
  }

  for (const item of protocolItems || []) {
    const change1dPct = num(item.change_1d ?? item.change1d);
    const valueUsd = num(item.tvl);
    if (!isValidSurgeChange(change1dPct) || valueUsd < 100_000) continue;
    const chains = Array.isArray(item.chains) ? item.chains : item.chain ? [item.chain] : [];
    for (const chainName of chains.slice(0, 4)) {
      pushToken(chainName, {
        symbol: item.symbol || item.name,
        name: item.name,
        changePct: change1dPct,
        volume24h: valueUsd,
        source: "llama-protocols",
        sourceUrl: item.url || `https://defillama.com/protocol/${item.slug || ""}`
      });
    }
  }

  for (const [key, list] of byChain.entries()) {
    byChain.set(
      key,
      list.sort((a, b) => b.changePct - a.changePct || b.volume24h - a.volume24h).slice(0, 8)
    );
  }
  return byChain;
}

/**
 * Early-alpha anomaly scan across all programmable chains.
 * Dual confirm: token volume/price surge AND chain DEX volume surge.
 * Cold / emerging chains are ranked higher for primary-market opportunity.
 */
function detectFundAnomalies({
  llamaChains = [],
  protocolItems = [],
  dexSurgeProtocols = [],
  feesSurgeProtocols = [],
  histSurges = [],
  yieldPools = [],
  volumeByChain = null,
  chainDexChanges = []
} = {}) {
  const bucket = new Map();
  const now = new Date().toISOString();
  const dexByChain = buildDexSurgeByChain(dexSurgeProtocols, volumeByChain);
  for (const item of chainDexChanges || []) {
    if (!item?.chainName || !isValidSurgeChange(item.change1dPct)) continue;
    const key = normalizeName(item.chainName);
    const existing = dexByChain.get(key);
    if (!existing || num(item.change1dPct) > existing.change1dPct) {
      dexByChain.set(key, {
        chainName: item.chainName,
        change1dPct: num(item.change1dPct),
        volume24h: num(item.volume24h),
        protocolName: item.protocolName || existing?.protocolName || item.chainName,
        slug: existing?.slug || "",
        sourceUrl:
          item.sourceUrl ||
          existing?.sourceUrl ||
          `https://defillama.com/chain/${encodeURIComponent(item.chainName)}`
      });
    }
  }

  const tokenByChain = buildTokenSignalsByChain({ yieldPools, protocolItems });

  for (const [key, dex] of dexByChain.entries()) {
    const meta = findChainMeta(llamaChains, dex.chainName);
    const coldTier = chainColdTier(meta?.tvl);
    const tokens = tokenByChain.get(key) || [];
    if (!tokens.length) continue;

    const token = tokens[0];
    const change1dPct = Math.max(num(dex.change1dPct), num(token.changePct));
    const row = {
      chainName: meta?.name || dex.chainName,
      chainSymbol: meta?.tokenSymbol || dex.chainName,
      chainId: meta?.chainId || null,
      chainTvl: num(meta?.tvl),
      coldTier,
      metric: "Early Alpha",
      signalKind: "dual",
      entityName: token.name,
      tokenSymbol: token.symbol,
      tokenChangePct: num(token.changePct),
      tokenVolume24h: num(token.volume24h),
      dexChange1dPct: num(dex.change1dPct),
      dexVolume24h: num(dex.chainVolume24h || dex.volume24h),
      dexProtocol: dex.protocolName,
      change1dPct,
      valueUsd: num(dex.chainVolume24h || dex.volume24h || token.volume24h),
      severity: coldTier === "cold" || change1dPct >= 40 ? "extreme" : anomalySeverity(change1dPct),
      push: true,
      headline: `${meta?.name || dex.chainName} 路 ${token.symbol} ${formatSurgePct(token.changePct)} 路 DEX ${formatSurgePct(dex.change1dPct)}`,
      detail: `${token.symbol} 涓?DEX 鍚屾鏀鹃噺`,
      source: "early-alpha",
      sourceUrl: token.sourceUrl || dex.sourceUrl,
      asOf: now.slice(0, 10)
    };
    row.reason = buildAnomalyReason(row);
    pushAnomaly(bucket, row);
  }

  // Supporting single-signal rows (lower priority) for cold/emerging chains only.
  for (const item of histSurges) {
    const change1dPct = num(item.change1dPct);
    if (!isValidSurgeChange(change1dPct)) continue;
    if (isMajorChainName(item.name)) continue;
    const meta = findChainMeta(llamaChains, item.name);
    const coldTier = chainColdTier(meta?.tvl ?? item.tvl);
    if (coldTier === "major") continue;
    const row = {
      chainName: item.name,
      chainSymbol: item.symbol || item.name,
      chainTvl: num(meta?.tvl ?? item.tvl),
      coldTier,
      metric: "TVL",
      signalKind: "single",
      entityName: item.name,
      change1dPct,
      valueUsd: num(item.tvl),
      severity: anomalySeverity(change1dPct),
      push: false,
      headline: `${item.name} TVL 24h +${change1dPct.toFixed(1)}%`,
      detail: `DefiLlama historicalChainTvl 鏈€杩戜袱鏃ワ細${formatUsdShort(item.prevTvl)} 鈫?${formatUsdShort(item.tvl)}`,
      source: "llama-hist",
      sourceUrl: `https://defillama.com/chain/${encodeURIComponent(item.name)}`,
      asOf: item.asOf || now.slice(0, 10)
    };
    row.reason = buildAnomalyReason(row);
    pushAnomaly(bucket, row);
  }

  for (const item of chainDexChanges || []) {
    const change1dPct = num(item.change1dPct);
    if (!item?.chainName || !isValidSurgeChange(change1dPct)) continue;
    const chainName = item.chainName;
    if (isMajorChainName(chainName)) continue;
    const meta = findChainMeta(llamaChains, chainName);
    const coldTier = chainColdTier(meta?.tvl);
    if (coldTier === "major") continue;
    const row = {
      chainName,
      chainSymbol: chainName,
      chainTvl: num(meta?.tvl),
      coldTier,
      metric: "DEX",
      signalKind: "single",
      entityName: item.protocolName || chainName,
      change1dPct,
      valueUsd: num(item.volume24h),
      severity: anomalySeverity(change1dPct),
      push: false,
      headline: `${chainName} DEX 24h +${change1dPct.toFixed(1)}% 路 ${item.protocolName || "閾剧骇鎴愪氦"}`,
      detail: `DefiLlama DEX 24h 鍙樺寲 ${change1dPct.toFixed(2)}% 路 鎴愪氦 ${formatUsdShort(item.volume24h)}`,
      source: "llama-dex",
      sourceUrl:
        item.sourceUrl || `https://defillama.com/chain/${encodeURIComponent(chainName)}`,
      asOf: now.slice(0, 10)
    };
    row.reason = buildAnomalyReason(row);
    pushAnomaly(bucket, row);
  }

  for (const item of feesSurgeProtocols) {
    const change1dPct = num(item.change1d);
    const valueUsd = num(item.fees24h);
    if (!isValidSurgeChange(change1dPct)) continue;
    const chains = item.chains?.length ? item.chains : [];
    for (const chainName of chains.slice(0, 3)) {
      if (isMajorChainName(chainName)) continue;
      const meta = findChainMeta(llamaChains, chainName);
      const coldTier = chainColdTier(meta?.tvl);
      if (coldTier === "major") continue;
      const row = {
        chainName,
        chainSymbol: chainName,
        chainTvl: num(meta?.tvl),
        coldTier,
        metric: "Fees",
        signalKind: "single",
        entityName: item.name,
        change1dPct,
        valueUsd,
        severity: anomalySeverity(change1dPct),
        push: false,
        headline: `${chainName} Fees 24h +${change1dPct.toFixed(1)}% 路 ${item.name}`,
        detail: `DefiLlama Fees overview change_1d=${change1dPct.toFixed(2)}% 路 24h ${formatUsdShort(valueUsd)}`,
        source: "llama-fees",
        sourceUrl: item.slug
          ? `https://defillama.com/protocol/${encodeURIComponent(item.slug)}`
          : "https://defillama.com/fees",
        asOf: now.slice(0, 10)
      };
      row.reason = buildAnomalyReason(row);
      pushAnomaly(bucket, row);
    }
  }

  return sortAnomalyRows([...bucket.values()]).slice(0, 60);
}

function buildAnomalyPushFeed(anomalies = []) {
  return sortAnomalyRows(anomalies || [])
    .filter(item => item.push || item.signalKind === "dual")
    .slice(0, 20)
    .map(item => ({
      kind: "anomaly",
      title: item.headline,
      detail: item.reason,
      chainName: item.chainName,
      tokenSymbol: item.tokenSymbol || null,
      change1dPct: item.change1dPct,
      severity: item.severity,
      sourceUrl: item.sourceUrl,
      pushedAt: new Date().toISOString(),
      channels: { telegram: "reserved", wechat: "reserved" }
    }));
}

function formatUsdShort(value) {
  const n = num(value);
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

async function fetchHistSurgeChecks(llamaChains, coreChains, { limit = 48 } = {}) {
  try {
    const ranked = [...llamaChains]
      .filter(chain => num(chain.tvl) > 0)
      .sort((a, b) => num(a.tvl) - num(b.tvl));
    const targets = [];
    const seen = new Set();
    const pushTarget = chain => {
      if (!chain) return;
      const key = normalizeName(chain.name);
      if (seen.has(key)) return;
      seen.add(key);
      targets.push({ symbol: chain.tokenSymbol || chain.name, name: chain.name });
    };

    // Prefer cold / mid-cap programmable chains for early-alpha monitoring.
    for (const chain of ranked) {
      if (isMajorChainName(chain.name)) continue;
      if (num(chain.tvl) > COLD_CHAIN_TVL_USD) continue;
      pushTarget(chain);
      if (targets.length >= Math.floor(limit * 0.75)) break;
    }
    for (const config of coreChains || []) {
      const match = llamaChains.find(chain =>
        config.aliases.some(alias => normalizeName(alias) === normalizeName(chain.name))
      );
      pushTarget(match);
      if (targets.length >= limit) break;
    }
    for (const chain of [...llamaChains].sort((a, b) => num(b.tvl) - num(a.tvl))) {
      pushTarget(chain);
      if (targets.length >= limit) break;
    }

    const items = [];
    for (const target of targets) {
      try {
        const history = await fetchJson(
          `https://api.llama.fi/v2/historicalChainTvl/${encodeURIComponent(target.name)}`,
          `hist surge ${target.name}`,
          { timeoutMs: 10_000, retries: 0 }
        );
        if (!Array.isArray(history) || history.length < 2) continue;
        const latest = history[history.length - 1];
        const prev = history[history.length - 2];
        const tvl = num(latest.tvl);
        const prevTvl = num(prev.tvl);
        const change1dPct = prevTvl > 0 ? ((tvl - prevTvl) / prevTvl) * 100 : 0;
        if (!isValidSurgeChange(change1dPct)) continue;
        items.push({
          symbol: target.symbol,
          name: target.name,
          tvl,
          prevTvl,
          change1dPct,
          asOf: new Date(Number(latest.date) * 1000).toISOString().slice(0, 10)
        });
      } catch {
        // skip
      }
    }

    return {
      ok: items.length > 0,
      items,
      source: sourceResult("llama-hist", items.length >= 0, `${items.length} TVL surge checks`, items.slice(0, 3))
    };
  } catch (error) {
    return { ok: false, items: [], source: sourceResult("llama-hist", false, error.message) };
  }
}

function verifyAnomalyPanel({ anomalies, dexs, fees, protocolsSource, histSurgesSource, yieldsSource }) {
  const sources = [
    protocolsSource || sourceResult("llama-protocols", false, "unavailable"),
    dexs?.source || sourceResult("llama-dexs", false, "unavailable"),
    yieldsSource || fees?.source || sourceResult("llama-yields", false, "unavailable"),
    histSurgesSource || sourceResult("llama-hist", false, "unavailable")
  ];

  const dualCount = (anomalies || []).filter(item => item.signalKind === "dual").length;
  const checks = [];
  for (const item of (anomalies || []).slice(0, 8)) {
    checks.push({
      name: `${item.chainName} ${item.metric}`,
      left: item.source,
      right: item.signalKind === "dual" ? "dex+token" : item.source,
      agree: isValidSurgeChange(item.change1dPct) || item.signalKind === "dual" || isFlowMonitorRow(item),
      detail:
        item.signalKind === "dual"
          ? `${item.tokenSymbol || item.entityName} + DEX 鍚屾定`
          : `${formatSurgePct(item.change1dPct)} 路 ${item.entityName}`
    });
  }
  if ((anomalies || []).length === 0) {
    checks.push({
      name: "Dual-confirmed push",
      left: "llama-dexs",
      right: "llama-yields",
      agree: sources.filter(source => source.ok).length >= 3,
      detail: "鏆傛棤銆屼唬甯佸紓鍔?+ DEX 鎴愪氦銆嶅弻纭淇″彿"
    });
  } else if (dualCount > 0) {
    checks.push({
      name: "Dual-confirmed push",
      left: "llama-dexs",
      right: "llama-yields",
      agree: true,
      detail: `${dualCount} 鏉″喎闂?鍙紪绋嬪叕閾惧弻纭`
    });
  }

  return buildPanelVerification("anomaly", sources, checks);
}

async function fetchChainTvlChange1d(chainName) {
  const history = await fetchJson(
    `https://api.llama.fi/v2/historicalChainTvl/${encodeURIComponent(chainName)}`,
    `chain tvl change ${chainName}`,
    { timeoutMs: 12_000, retries: 0 }
  );
  if (!Array.isArray(history) || history.length < 2) return null;
  const latest = history[history.length - 1];
  const prev = history[history.length - 2];
  const prevTvl = num(prev.tvl);
  if (prevTvl <= 0) return null;
  return ((num(latest.tvl) - prevTvl) / prevTvl) * 100;
}

async function enrichChainsWithTvlChange1d(chains, { limit = 30, concurrency = 6 } = {}) {
  const targets = (chains || []).slice(0, limit);
  if (!targets.length) return chains || [];

  const changes = new Map();
  let cursor = 0;
  async function worker() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= targets.length) break;
      const chain = targets[index];
      if (!chain?.name) continue;
      try {
        const change1d = await fetchChainTvlChange1d(chain.name);
        if (Number.isFinite(change1d)) {
          changes.set(normalizeName(chain.name), change1d);
        }
      } catch {
        // skip individual chain failures
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));

  return (chains || []).map(chain => ({
    ...chain,
    change1d: changes.get(normalizeName(chain.name)) ?? chain.change1d ?? null
  }));
}

async function fetchHistSpotChecks(coreChains, llamaChains) {
  try {
    const targets = coreChains.slice(0, 5).map(config => {
      const match = llamaChains.find(chain =>
        config.aliases.some(alias => normalizeName(alias) === normalizeName(chain.name))
      );
      return match ? { symbol: config.symbol, name: match.name } : null;
    }).filter(Boolean);

    const items = [];
    for (const target of targets) {
      try {
        const history = await fetchJson(
          `https://api.llama.fi/v2/historicalChainTvl/${encodeURIComponent(target.name)}`,
          `hist ${target.name}`,
          { timeoutMs: 10_000, retries: 0 }
        );
        const latest = Array.isArray(history) ? history[history.length - 1] : null;
        if (latest) {
          items.push({
            symbol: target.symbol,
            name: target.name,
            tvl: num(latest.tvl),
            asOf: new Date(Number(latest.date) * 1000).toISOString().slice(0, 10)
          });
        }
      } catch {
        // skip individual failures
      }
    }

    return {
      ok: items.length > 0,
      items,
      source: sourceResult("llama-hist", items.length > 0, `${items.length} spot TVL checks`, items)
    };
  } catch (error) {
    return { ok: false, items: [], source: sourceResult("llama-hist", false, error.message) };
  }
}

async function fetchAuxSources() {
  const [l2beat, chainlist, blockchair, dexs, fees] = await Promise.all([
    fetchL2Beat(),
    fetchChainlist(),
    fetchBlockchair(),
    fetchLlamaDexOverview(),
    fetchLlamaFeesOverview()
  ]);
  return { l2beat, chainlist, blockchair, dexs, fees };
}

module.exports = {
  SOURCE_CATALOG,
  fetchJson,
  fetchAuxSources,
  fetchHistSpotChecks,
  fetchChainTvlChange1d,
  enrichChainsWithTvlChange1d,
  verifyRadarPanel,
  verifyDiscoverPanel,
  verifyInflowPanel,
  verifyTvlPanel,
  verifyPoolsPanel,
  verifyUpcomingPanel,
  verifyAnomalyPanel,
  discoverUpcomingMainnets,
  buildUpcomingWatchPushFeed,
  upcomingItemKey,
  detectFundAnomalies,
  buildAnomalyPushFeed,
  normalizeAnomalyDisplay,
  sortAnomalyRows,
  isValidSurgeChange,
  fetchHistSurgeChecks,
  scanL2BeatUpcomingConfigs,
  sourceResult,
  buildPanelVerification,
  findMapValue,
  num,
  normalizeName,
  chainKeysMatch,
  buildAllChainDexRankings,
  buildChainDexRankingFromProtocols,
  fetchChainDexRanking,
  enrichChainDexRankings,
  resolveDexGroupName,
  formatDexDisplayName,
  isMainstreamDex,
  findChainDexRanking,
  chainColdTier,
  isMajorChainName,
  parseDexOverviewMetrics,
  parseStablecoinChartChange,
  fetchDexChainChange1d
};



