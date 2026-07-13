/**
 * User-selected chain monitoring snapshots + push digest (TG/WeChat reserved).
 */
const crossVerify = require("./cross-verify");

const { fetchJson, num, normalizeName, chainKeysMatch, findMapValue, sourceResult } = crossVerify;

const MEMBERSHIP_LIMITS = {
  free: 0,
  member: 5,
  pro: 999
};

const TOP_MCAP_SYMBOLS = new Set([
  "BTC",
  "ETH",
  "SOL",
  "BNB",
  "XRP",
  "USDT",
  "USDC",
  "DOGE",
  "ADA",
  "TRX",
  "AVAX",
  "LINK",
  "TON",
  "SHIB",
  "DOT",
  "BCH",
  "LEO",
  "DAI",
  "UNI",
  "NEAR"
]);

const GECKO_NETWORKS = {
  ethereum: "eth",
  eth: "eth",
  base: "base",
  solana: "solana",
  sol: "solana",
  bsc: "bsc",
  binance: "bsc",
  bnbchain: "bsc",
  tron: "tron",
  trx: "tron",
  arbitrum: "arbitrum",
  optimism: "optimism",
  opmainnet: "optimism",
  polygon: "polygon_pos",
  polygonpos: "polygon_pos",
  avalanche: "avax",
  avax: "avax",
  sui: "sui-network",
  linea: "linea",
  blast: "blast",
  scroll: "scroll",
  zksyncera: "zksync",
  mantle: "mantle",
  fantom: "ftm",
  cronos: "cro",
  gnosis: "xdai",
  celo: "celo",
  moonbeam: "moonbeam",
  aurora: "aurora",
  metis: "metis",
  boba: "boba",
  mode: "mode",
  zora: "zora",
  berachain: "berachain",
  hyperliquid: "hyperliquid",
  hyperliquidl1: "hyperliquid",
  robinhood: "robinhood",
  robinhoodchain: "robinhood",
  cookiechain: "cookie",
  bittensor: "bittensor",
  canton: "canton",
  fluent: "fluent",
  pharos: "pharos",
  xlayer: "xlayer",
  xlayerchain: "xlayer"
};

const DEXSCREENER_CHAINS = {
  eth: "ethereum",
  ethereum: "ethereum",
  base: "base",
  solana: "solana",
  bsc: "bsc",
  tron: "tron",
  arbitrum: "arbitrum",
  optimism: "optimism",
  polygon_pos: "polygon",
  polygon: "polygon",
  avax: "avalanche",
  "sui-network": "sui",
  linea: "linea",
  blast: "blast",
  scroll: "scroll",
  zksync: "zksync",
  mantle: "mantle",
  ftm: "fantom",
  cro: "cronos",
  xdai: "gnosis",
  celo: "celo",
  moonbeam: "moonbeam",
  aurora: "aurora",
  metis: "metis",
  boba: "boba",
  mode: "mode",
  zora: "zora",
  berachain: "berachain",
  hyperliquid: "hyperliquid"
};

const MEME_COLD_MAX_MARKET_CAP_USD = 20_000_000;

const STABLE_KEYWORDS = [
  "usd",
  "usdt",
  "usdc",
  "dai",
  "busd",
  "tusd",
  "usdd",
  "usde",
  "fdusd",
  "frax",
  "eurs",
  "eurc",
  "usdp",
  "lusd",
  "susd",
  "cusd",
  "usds",
  "pyusd",
  "crvusd",
  "gusd"
];

function chainLimitForTier(tier) {
  return MEMBERSHIP_LIMITS[tier] ?? MEMBERSHIP_LIMITS.free;
}

function normalizeTier(tier) {
  if (tier === "pro") return "pro";
  if (tier === "member_max" || tier === "max" || tier === "member" || tier === "vip") return "member";
  return "free";
}

function isPaidTier(tier) {
  const normalized = normalizeTier(tier);
  return normalized === "member" || normalized === "pro";
}

function isStableToken(symbol, name) {
  const sym = String(symbol || "").toUpperCase();
  const label = String(name || "").toLowerCase();
  if (STABLE_KEYWORDS.some(key => sym.includes(key.toUpperCase()) || label.includes(key))) return true;
  if (/\b(usd|eur|gbp|jpy|cnh)\b/i.test(label)) return true;
  return false;
}

function isExcludedAlphaToken(symbol, name) {
  const sym = String(symbol || "").toUpperCase();
  if (!sym || sym.length > 12) return true;
  if (TOP_MCAP_SYMBOLS.has(sym)) return true;
  if (isStableToken(sym, name)) return true;
  if (/^W(ETH|BTC|BNB|SOL|AVAX|MATIC|FTM|POL|CRO|KAVA|GLMR|MOVR|ONE|CELO|METIS|FTM)$/i.test(sym)) return true;
  return false;
}

function isChainGasToken(symbol, chainGasSymbol, chainName) {
  const sym = String(symbol || "").toUpperCase();
  if (!sym) return false;
  const gas = String(chainGasSymbol || "").toUpperCase();
  if (gas && sym === gas) return true;
  const symNorm = normalizeName(sym);
  const chainNorm = normalizeName(chainName);
  if (symNorm && chainNorm && symNorm === chainNorm) return true;
  if (symNorm && chainNorm && chainNorm.startsWith(symNorm) && symNorm.length >= 3) return true;
  return false;
}

function isEligibleColdMemeToken(item) {
  const marketCap = Number(item?.marketCapUsd);
  const fdv = Number(item?.fdvUsd);
  const cap =
    Number.isFinite(marketCap) && marketCap > 0
      ? marketCap
      : Number.isFinite(fdv) && fdv > 0
        ? fdv
        : null;
  if (cap == null || cap >= MEME_COLD_MAX_MARKET_CAP_USD) return false;

  const symbol = item?.tokenSymbol;
  const name = item?.tokenName || symbol;
  if (isExcludedAlphaToken(symbol, name)) return false;
  if (isChainGasToken(symbol, item?.chainGasSymbol, item?.chainName || item?.chain)) return false;
  return true;
}

function resolveGeckoNetwork(chainSymbol, chainName) {
  const keys = [chainSymbol, chainName, chainName?.replace(/\s+/g, "")].filter(Boolean);
  for (const key of keys) {
    const norm = normalizeName(key);
    if (GECKO_NETWORKS[norm]) return GECKO_NETWORKS[norm];
  }
  for (const key of keys) {
    const norm = normalizeName(key);
    for (const [alias, network] of Object.entries(GECKO_NETWORKS)) {
      if (norm.includes(alias) || alias.includes(norm)) return network;
    }
  }
  return null;
}

function resolveLlamaChain(llamaChains, symbol, name) {
  const aliases = [symbol, name].filter(Boolean);
  return (llamaChains || []).find(chain => aliases.some(alias => chainKeysMatch(alias, chain.name))) || null;
}

function resolveStableRow(stableRows, symbol, name) {
  const aliases = [symbol, name].filter(Boolean);
  return (stableRows || []).find(row => aliases.some(alias => chainKeysMatch(alias, row.name))) || null;
}

function resolveDexRanking(rankings, symbol, name) {
  if (!rankings) return null;
  const aliases = [symbol, name].filter(Boolean);
  for (const value of Object.values(rankings)) {
    if (aliases.some(alias => chainKeysMatch(alias, value.chainName))) return value;
  }
  return null;
}

function bridgeProtocolsForChain(protocols, symbol, name) {
  const aliases = [symbol, name].filter(Boolean);
  return (protocols || [])
    .filter(item => {
      const chains = Array.isArray(item.chains) ? item.chains : [];
      const onChain = chains.some(chain => aliases.some(alias => chainKeysMatch(alias, chain)));
      if (!onChain) return false;
      const category = String(item.category || "").toLowerCase();
      const label = String(item.name || "").toLowerCase();
      return category.includes("bridge") || label.includes("bridge") || label.includes("cross-chain");
    })
    .sort((a, b) => num(b.tvl) - num(a.tvl))
    .slice(0, 6)
    .map(item => ({
      name: item.name,
      tvl: num(item.tvl),
      change1d: num(item.change_1d),
      category: item.category || "Bridge",
      sourceUrl: item.url || `https://defillama.com/protocol/${item.slug || ""}`
    }));
}

function defiProtocolsForChain(protocols, symbol, name) {
  const aliases = [symbol, name].filter(Boolean);
  return (protocols || []).filter(item => {
    const chains = Array.isArray(item.chains) ? item.chains : [];
    return chains.some(chain => aliases.some(alias => chainKeysMatch(alias, chain))) && num(item.tvl) > 0;
  }).length;
}

function classifyAlphaToken(pool, tokenMeta) {
  const tags = [];
  const createdAt = pool.pool_created_at ? new Date(pool.pool_created_at) : null;
  if (createdAt && Date.now() - createdAt.getTime() <= 7 * 24 * 60 * 60_000) tags.push("new");
  const change24 = num(pool.price_change_percentage?.h24);
  const vol24 = num(pool.volume_usd?.h24);
  if (change24 >= 25 || vol24 >= 500_000) tags.push("surge");
  const label = String(tokenMeta?.symbol || pool.name || "").toLowerCase();
  if (/pepe|doge|shib|meme|cat|frog|moon|inu|elon|trump|ai\b/.test(label)) tags.push("meme");
  if (!tags.length) tags.push("alpha");
  return tags;
}

function pickAlphaTokens(pools, includedTokens) {
  const rows = [];
  for (const pool of pools || []) {
    const tokenId = pool.relationships?.base_token?.data?.id;
    const tokenMeta = includedTokens?.find(item => item.id === tokenId);
    const symbol = tokenMeta?.attributes?.symbol || pool.name?.split("/")?.[0]?.trim() || "";
    const name = tokenMeta?.attributes?.name || symbol;
    if (isExcludedAlphaToken(symbol, name)) continue;
    const vol24 = num(pool.volume_usd?.h24);
    if (vol24 < 5_000) continue;
    rows.push({
      symbol,
      name,
      volume24h: vol24,
      priceChange24h: num(pool.price_change_percentage?.h24),
      fdvUsd: num(pool.fdv_usd),
      marketCapUsd: num(pool.market_cap_usd),
      poolCreatedAt: pool.pool_created_at || null,
      dex: pool.relationships?.dex?.data?.id || null,
      tags: classifyAlphaToken(pool.attributes || pool, tokenMeta?.attributes || {}),
      source: "geckoterminal",
      sourceUrl: tokenMeta?.attributes?.coingecko_coin_id
        ? `https://www.coingecko.com/en/coins/${tokenMeta.attributes.coingecko_coin_id}`
        : `https://www.geckoterminal.com/explore?query=${encodeURIComponent(symbol)}`
    });
  }
  return rows.sort((a, b) => b.volume24h - a.volume24h).slice(0, 10);
}

async function fetchGeckoTrending(networkId) {
  if (!networkId) return { ok: false, tokens: [], error: "no gecko network mapping" };
  try {
    const url = `https://api.geckoterminal.com/api/v2/networks/${encodeURIComponent(networkId)}/trending_pools?include=base_token`;
    const json = await fetchJson(url, "GeckoTerminal trending", { timeoutMs: 5_000, retries: 0 });
    const pools = (json.data || []).map(item => ({ ...item.attributes, relationships: item.relationships }));
    const includedTokens = (json.included || []).filter(item => item.type === "token");
    const tokens = pickAlphaTokens(pools, includedTokens);
    return {
      ok: true,
      tokens,
      networkId,
      source: sourceResult("geckoterminal", true, `${networkId} · ${tokens.length} alpha tokens`)
    };
  } catch (error) {
    return {
      ok: false,
      tokens: [],
      error: error.message,
      source: sourceResult("geckoterminal", false, error.message)
    };
  }
}

function resolveDexscreenerChain(networkId) {
  if (!networkId) return null;
  return DEXSCREENER_CHAINS[networkId] || DEXSCREENER_CHAINS[normalizeName(networkId)] || null;
}

async function fetchDexscreenerAlpha(networkId) {
  const chainId = resolveDexscreenerChain(networkId);
  if (!chainId) {
    return {
      ok: false,
      tokens: [],
      error: "no dexscreener chain mapping",
      source: sourceResult("dexscreener", false, "no chain mapping")
    };
  }
  try {
    const boosts = await fetchJson("https://api.dexscreener.com/token-boosts/top/v1", "Dexscreener boosts", {
      timeoutMs: 4_000,
      retries: 0
    });
    const chainBoosts = (Array.isArray(boosts) ? boosts : []).filter(item => item.chainId === chainId).slice(0, 4);
    const tokens = [];
    for (const boost of chainBoosts) {
      if (!boost.tokenAddress) continue;
      let symbol = "";
      let volume24h = 0;
      let priceChange24h = null;
      let pairUrl = boost.url || `https://dexscreener.com/${chainId}/${boost.tokenAddress}`;
      try {
        const detail = await fetchJson(
          `https://api.dexscreener.com/latest/dex/tokens/${boost.tokenAddress}`,
          "Dexscreener token",
          { timeoutMs: 2_000, retries: 0 }
        );
        const pairs = Array.isArray(detail.pairs) ? detail.pairs : [];
        const best = pairs
          .filter(pair => pair.chainId === chainId)
          .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24))[0];
        if (best) {
          symbol = best.baseToken?.symbol || symbol;
          volume24h = num(best.volume?.h24);
          priceChange24h = num(best.priceChange?.h24);
          pairUrl = best.url || pairUrl;
        }
      } catch {
        // keep boost-only metadata
      }
      if (!symbol) {
        const slug = String(boost.url || "").split("/").pop() || "TOKEN";
        symbol = slug.slice(0, 12).toUpperCase();
      }
      if (isExcludedAlphaToken(symbol, boost.description || symbol)) continue;
      if (volume24h < 1_000 && !boost.totalAmount) continue;
      const tags = [];
      if (/meme|pepe|doge|cat|frog|moon|inu|pump/i.test(`${symbol} ${boost.description || ""}`)) tags.push("meme");
      if (num(boost.totalAmount) >= 200 || volume24h >= 100_000) tags.push("surge");
      if (!tags.length) tags.push("alpha");
      tokens.push({
        symbol,
        name: symbol,
        volume24h: volume24h || num(boost.totalAmount) * 1000,
        priceChange24h,
        fdvUsd: null,
        marketCapUsd: null,
        poolCreatedAt: null,
        dex: "dexscreener-boost",
        tags,
        source: "dexscreener",
        sourceUrl: pairUrl
      });
    }
    return {
      ok: tokens.length > 0,
      tokens: tokens.sort((a, b) => b.volume24h - a.volume24h).slice(0, 10),
      networkId: chainId,
      source: sourceResult("dexscreener", tokens.length > 0, `${chainId} · ${tokens.length} alpha tokens`)
    };
  } catch (error) {
    return {
      ok: false,
      tokens: [],
      error: error.message,
      source: sourceResult("dexscreener", false, error.message)
    };
  }
}

async function fetchLlamaYieldAlpha(chainName, poolsCache) {
  if (!chainName) {
    return {
      ok: false,
      tokens: [],
      source: sourceResult("llama-yields", false, "no chain name")
    };
  }
  try {
    const pools = poolsCache || (await fetchJson("https://yields.llama.fi/pools", "DefiLlama yields", {
      timeoutMs: 30_000,
      retries: 0
    }).then(json => (Array.isArray(json.data) ? json.data : [])));
    const tokens = pools
      .filter(item => chainKeysMatch(item.chain, chainName))
      .filter(item => !item.stablecoin)
      .filter(item => num(item.volumeUsd1d) >= 2_000)
      .map(item => {
        const symbol = String(item.symbol || "").split("-")[0].trim();
        return {
          symbol,
          name: `${symbol} · ${item.project || "pool"}`,
          volume24h: num(item.volumeUsd1d),
          priceChange24h: num(item.apyPct1D),
          fdvUsd: null,
          marketCapUsd: null,
          poolCreatedAt: null,
          dex: item.project || "yields",
          tags: [num(item.apyPct1D) >= 20 ? "surge" : "alpha"],
          source: "yields",
          sourceUrl: `https://defillama.com/yields?pool=${encodeURIComponent(item.pool)}`
        };
      })
      .filter(item => !isExcludedAlphaToken(item.symbol, item.name))
      .sort((a, b) => b.volume24h - a.volume24h)
      .slice(0, 10);
    return {
      ok: tokens.length > 0,
      tokens,
      networkId: chainName,
      source: sourceResult("llama-yields", tokens.length > 0, `${chainName} · ${tokens.length} yield pools`)
    };
  } catch (error) {
    return {
      ok: false,
      tokens: [],
      error: error.message,
      source: sourceResult("llama-yields", false, error.message)
    };
  }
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

function resolveCustomSelection(pick, chainlist, llamaChains) {
  const hydrated = hydrateChainlist(chainlist);
  const listed =
    pick?.chainId != null && hydrated?.byChainId
      ? hydrated.byChainId.get(String(pick.chainId))
      : hydrated?.byName?.get(normalizeName(pick.name || pick.symbol || ""));
  const symbol =
    String(pick.symbol || listed?.nativeCurrency?.symbol || pick.name || "CHAIN")
      .trim()
      .slice(0, 12) || "CHAIN";
  const name = pick.name || listed?.name || symbol;
  let llamaChain = resolveLlamaChain(llamaChains, symbol, name);
  if (!llamaChain && listed) {
    llamaChain = resolveLlamaChain(llamaChains, listed.name, listed.title);
  }
  const rpcFromPick = Array.isArray(pick.rpcUrls)
    ? pick.rpcUrls.filter(Boolean)
    : String(pick.rpcUrls || "")
        .split(",")
        .map(item => item.trim())
        .filter(Boolean);
  return {
    ...pick,
    custom: Boolean(pick.custom || pick.chainId),
    symbol,
    name: llamaChain?.name || listed?.name || name,
    chainId: pick.chainId ?? llamaChain?.chainId ?? listed?.chainId ?? null,
    explorerUrl: pick.explorerUrl || listed?.explorers?.[0]?.url || null,
    websiteUrl: pick.websiteUrl || listed?.infoURL || null,
    rpcUrls: rpcFromPick.length
      ? rpcFromPick.slice(0, 3)
      : Array.isArray(listed?.rpc)
        ? listed.rpc.filter(Boolean).slice(0, 3)
        : [],
    nativeCurrency: pick.nativeCurrency || listed?.nativeCurrency || null,
    chainlistUrl: pick.chainId ? `https://chainlist.org/chain/${pick.chainId}` : null,
    llamaChain
  };
}

function selectionKey(item) {
  if (item?.chainId != null) return `id:${item.chainId}`;
  return String(item?.symbol || item || "")
    .trim()
    .toUpperCase();
}

async function fetchDexChainSnapshot(chainName) {
  if (!chainName) return { volume24h: null, change1d: null };
  try {
    const json = await fetchJson(
      `https://api.llama.fi/overview/dexs/${encodeURIComponent(chainName)}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`,
      `DEX chain ${chainName}`,
      { timeoutMs: 6_000, retries: 0 }
    );
    return {
      volume24h: num(json.total24h),
      change1d: Number.isFinite(num(json.change_1d)) ? num(json.change_1d) : null
    };
  } catch {
    return { volume24h: null, change1d: null };
  }
}

async function fetchDexscreenerByChainName(chainName) {
  if (!chainName) {
    return {
      ok: false,
      tokens: [],
      source: sourceResult("dexscreener", false, "no chain name")
    };
  }
  try {
    const json = await fetchJson(
      `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(chainName)}`,
      "Dexscreener search",
      { timeoutMs: 5_000, retries: 0 }
    );
    const pairs = (Array.isArray(json.pairs) ? json.pairs : [])
      .filter(pair => {
        const label = `${pair.chainId || ""} ${pair.dexId || ""}`.toLowerCase();
        const target = normalizeName(chainName);
        return label.includes(target) || normalizeName(pair.baseToken?.name || "").includes(target);
      })
      .sort((a, b) => num(b.volume?.h24) - num(a.volume?.h24))
      .slice(0, 20);
    const tokens = [];
    const seen = new Set();
    for (const pair of pairs) {
      const symbol = pair.baseToken?.symbol || "";
      const name = pair.baseToken?.name || symbol;
      if (!symbol || seen.has(symbol.toUpperCase()) || isExcludedAlphaToken(symbol, name)) continue;
      seen.add(symbol.toUpperCase());
      tokens.push({
        symbol,
        name,
        volume24h: num(pair.volume?.h24),
        priceChange24h: num(pair.priceChange?.h24),
        fdvUsd: num(pair.fdv),
        marketCapUsd: num(pair.marketCap),
        poolCreatedAt: pair.pairCreatedAt ? new Date(pair.pairCreatedAt).toISOString() : null,
        dex: pair.dexId || "dexscreener",
        tags: classifyAlphaToken({ price_change_percentage: { h24: pair.priceChange?.h24 }, volume_usd: { h24: pair.volume?.h24 }, pool_created_at: pair.pairCreatedAt }, { symbol }),
        source: "dexscreener",
        sourceUrl: pair.url || `https://dexscreener.com/search?q=${encodeURIComponent(symbol)}`
      });
    }
    return {
      ok: tokens.length > 0,
      tokens: tokens.sort((a, b) => b.volume24h - a.volume24h).slice(0, 10),
      networkId: chainName,
      source: sourceResult("dexscreener", tokens.length > 0, `${chainName} · ${tokens.length} pairs`)
    };
  } catch (error) {
    return {
      ok: false,
      tokens: [],
      error: error.message,
      source: sourceResult("dexscreener", false, error.message)
    };
  }
}

async function fetchAlphaTokensForChain(networkId, chainName, yieldsCache) {
  const yields = await fetchLlamaYieldAlpha(chainName, yieldsCache);
  if (yields.ok && yields.tokens.length) return yields;

  const [dexscreener, search, gecko] = await Promise.all([
    networkId ? fetchDexscreenerAlpha(networkId) : Promise.resolve({ ok: false, tokens: [] }),
    fetchDexscreenerByChainName(chainName),
    fetchGeckoTrending(networkId)
  ]);
  if (dexscreener.ok && dexscreener.tokens.length) return dexscreener;
  if (search.ok && search.tokens.length) return search;
  if (gecko.ok && gecko.tokens.length) return gecko;
  return yields.tokens.length ? yields : search.tokens.length ? search : dexscreener.tokens.length ? dexscreener : gecko;
}

function buildPushDigest(snapshot) {
  const items = [];
  const m = snapshot.metrics || {};
  if (m.tvlChange1d != null && Math.abs(m.tvlChange1d) >= 12) {
    items.push({
      kind: "tvl",
      title: `${snapshot.symbol} TVL ${m.tvlChange1d >= 0 ? "+" : ""}${m.tvlChange1d.toFixed(1)}%`,
      detail: `TVL ${Math.round(m.tvl || 0).toLocaleString()} USD · 24h 变化`
    });
  }
  if (m.dexChange1d != null && Math.abs(m.dexChange1d) >= 12) {
    items.push({
      kind: "dex",
      title: `${snapshot.symbol} DEX 24h ${m.dexChange1d >= 0 ? "+" : ""}${m.dexChange1d.toFixed(1)}%`,
      detail: `DEX 24h ${Math.round(m.dexVolume24h || 0).toLocaleString()} USD`
    });
  }
  if (m.feesChange1d != null && Math.abs(m.feesChange1d) >= 12) {
    items.push({
      kind: "fees",
      title: `${snapshot.symbol} Fees 24h ${m.feesChange1d >= 0 ? "+" : ""}${m.feesChange1d.toFixed(1)}%`,
      detail: `Fees 24h ${Math.round(m.fees24h || 0).toLocaleString()} USD`
    });
  }
  for (const bridge of (snapshot.bridges || []).slice(0, 2)) {
    if (bridge.change1d != null && Math.abs(bridge.change1d) >= 12) {
      items.push({
        kind: "bridge",
        title: `${snapshot.symbol} 跨链桥 ${bridge.name} ${bridge.change1d >= 0 ? "+" : ""}${bridge.change1d.toFixed(1)}%`,
        detail: `Bridge TVL ${Math.round(bridge.tvl || 0).toLocaleString()} USD`
      });
    }
  }
  for (const token of (snapshot.alphaTokens || []).filter(t => t.tags.includes("surge") || t.tags.includes("new")).slice(0, 3)) {
    items.push({
      kind: "alpha",
      title: `${snapshot.symbol} DEX 热点 ${token.symbol}`,
      detail: `24h 成交 ${Math.round(token.volume24h).toLocaleString()} USD · ${token.tags.join(" · ")} · 一级市场`
    });
  }
  return items;
}

function buildChainSnapshot({
  symbol,
  name,
  llamaChain,
  dexRanking,
  stableRow,
  bridgeRows,
  defiCount,
  fees24h,
  feesChange1d,
  dexChange1d,
  dexVolume24h,
  gecko,
  customMeta = null
}) {
  const metrics = {
    tvl: llamaChain ? num(llamaChain.tvl) : null,
    tvlChange1d: llamaChain ? num(llamaChain.change_1d) : null,
    dexVolume24h: dexVolume24h ?? dexRanking?.totalVolume24h ?? null,
    dexChange1d: dexChange1d ?? null,
    fees24h: fees24h || null,
    feesChange1d: feesChange1d ?? null,
    defiProtocols: defiCount,
    stablecoinUsd: stableRow?.circulatingUsd ?? null
  };
  const snapshot = {
    symbol,
    name: name || symbol,
    chainId: customMeta?.chainId ?? llamaChain?.chainId ?? null,
    custom: Boolean(customMeta?.custom),
    explorerUrl: customMeta?.explorerUrl || null,
    websiteUrl: customMeta?.websiteUrl || null,
    rpcUrls: customMeta?.rpcUrls || [],
    chainlistUrl: customMeta?.chainlistUrl || null,
    metrics,
    bridges: bridgeRows,
    stableDepth: stableRow
      ? {
          circulatingUsd: stableRow.circulatingUsd,
          name: stableRow.name,
          sourceUrl: stableRow.sourceUrl || "https://defillama.com/stablecoins/chains"
        }
      : null,
    alphaTokens: gecko?.tokens || [],
    sourceUrl: llamaChain
      ? `https://defillama.com/chain/${encodeURIComponent(llamaChain.name)}`
      : "https://defillama.com/chains",
    sources: ["defillama", gecko?.ok ? "geckoterminal" : null].filter(Boolean)
  };
  snapshot.pushItems = buildPushDigest(snapshot);
  return snapshot;
}

function verifyChainWatchPanel({ snapshots, llamaSource, dexSource, stableSource, geckoResults }) {
  const sources = [llamaSource, dexSource, stableSource, ...(geckoResults || []).map(item => item.source)].filter(
    Boolean
  );
  const checks = [];
  for (const snap of snapshots || []) {
    checks.push({
      label: `${snap.symbol} metrics`,
      ok: snap.metrics?.tvl != null || snap.metrics?.dexVolume24h != null,
      detail: `TVL ${snap.metrics?.tvl ?? "n/a"} · DEX ${snap.metrics?.dexVolume24h ?? "n/a"}`
    });
  }
  checks.push({
    label: "alpha tokens",
    ok: (snapshots || []).some(item => item.alphaTokens?.length),
    detail: `${(snapshots || []).reduce((sum, item) => sum + (item.alphaTokens?.length || 0), 0)} tokens`
  });
  return crossVerify.buildPanelVerification("chainWatch", sources, checks);
}

async function buildChainWatchBoard({
  selections = [],
  tier = "free",
  context = {}
}) {
  const normalizedTier = normalizeTier(tier);
  const limit = chainLimitForTier(normalizedTier);
  const unique = [];
  for (const item of selections) {
    const resolved = resolveCustomSelection(item, context.chainlist, context.llamaChains || []);
    const key = selectionKey(resolved);
    if (!key || unique.some(row => selectionKey(row) === key)) continue;
    unique.push(resolved);
    if (unique.length >= limit) break;
  }

  const llamaChains = context.llamaChains || [];
  const protocols = context.protocols || [];
  const stableRows = context.stableRows || [];
  const dexRankings = context.dexRankings || {};
  const volumeByChain = context.volumeByChain;
  const feesByChain = context.feesByChain;

  const snapshots = [];
  const geckoResults = [];
  let yieldsCache = context.yieldsPools || null;
  if (!yieldsCache) {
    try {
    const json = await fetchJson("https://yields.llama.fi/pools", "DefiLlama yields", {
        timeoutMs: 10_000,
        retries: 0
      });
      yieldsCache = Array.isArray(json.data) ? json.data : [];
    } catch {
      yieldsCache = [];
    }
  }

  const snapshotResults = await Promise.all(unique.map(async pick => {
    const llamaChain = pick.llamaChain || resolveLlamaChain(llamaChains, pick.symbol, pick.name);
    const aliases = [pick.symbol, pick.name, llamaChain?.name].filter(Boolean);
    const dexRanking = resolveDexRanking(dexRankings, ...aliases);
    const stableRow = resolveStableRow(stableRows, ...aliases);
    const bridgeRows = bridgeProtocolsForChain(protocols, ...aliases);
    const defiCount = defiProtocolsForChain(protocols, ...aliases);
    const fees24h = findMapValue(feesByChain, aliases);
    const networkId = resolveGeckoNetwork(pick.symbol, llamaChain?.name || pick.name);
    const chainNameForDex = llamaChain?.name || pick.name;
    const [gecko, dexSnap] = await Promise.all([
      fetchAlphaTokensForChain(networkId, chainNameForDex, yieldsCache),
      fetchDexChainSnapshot(chainNameForDex)
    ]);
    const dexVolume24h =
      dexSnap.volume24h != null && dexSnap.volume24h > 0
        ? dexSnap.volume24h
        : dexRanking?.totalVolume24h ?? null;

    return {
      gecko,
      snapshot: buildChainSnapshot({
        symbol: pick.symbol,
        name: llamaChain?.name || pick.name,
        llamaChain,
        dexRanking,
        stableRow,
        bridgeRows,
        defiCount,
        fees24h,
        feesChange1d: null,
        dexChange1d: dexSnap.change1d,
        dexVolume24h,
        gecko,
        customMeta: pick.custom
          ? {
              custom: true,
              chainId: pick.chainId,
              explorerUrl: pick.explorerUrl,
              websiteUrl: pick.websiteUrl,
              rpcUrls: pick.rpcUrls,
              chainlistUrl: pick.chainlistUrl
            }
          : null
      })
    };
  }));

  for (const result of snapshotResults) {
    geckoResults.push(result.gecko);
    snapshots.push(result.snapshot);
  }

  const verification = verifyChainWatchPanel({
    snapshots,
    llamaSource: context.llamaSource,
    dexSource: context.dexSource,
    stableSource: context.stableSource,
    geckoResults
  });

  const pushFeed = snapshots.flatMap(item =>
    (item.pushItems || []).map(row => ({
      ...row,
      chain: item.symbol,
      chainName: item.name,
      at: new Date().toISOString()
    }))
  );

  return {
    tier: normalizedTier,
    limit,
    selected: unique.length,
    snapshots,
    pushFeed,
    verification,
    membership: {
      free: { label: "普通用户", limit: MEMBERSHIP_LIMITS.free, note: "无监控与推送权限" },
      member: { label: "会员", limit: MEMBERSHIP_LIMITS.member, note: "含监控、订阅与 TG/微信推送" },
      pro: { label: "Pro 会员", limit: MEMBERSHIP_LIMITS.pro, note: "含会员全部能力 + 代币/钱包级监控与定制服务" }
    },
    pushChannels: {
      telegram: {
        enabled: isPaidTier(normalizedTier),
        status: isPaidTier(normalizedTier) ? "ready" : "member_only",
        hint: "Bot Token + Chat ID · 推送异动、meme 与监控摘要"
      },
      wechat: {
        enabled: isPaidTier(normalizedTier),
        status: isPaidTier(normalizedTier) ? "ready" : "member_only",
        hint: "企业微信 Webhook · 推送异动、meme 与监控摘要"
      }
    }
  };
}

async function fetchProtocolsCatalog() {
  try {
    const json = await fetchJson("https://api.llama.fi/protocols", "DefiLlama protocols catalog", {
      timeoutMs: 25_000,
      retries: 0
    });
    return {
      ok: true,
      items: Array.isArray(json) ? json : [],
      source: sourceResult("llama-protocols", true, `${Array.isArray(json) ? json.length : 0} protocols`)
    };
  } catch (error) {
    return {
      ok: false,
      items: [],
      source: sourceResult("llama-protocols", false, error.message)
    };
  }
}

async function resolveChainWatchImport({ chainId, name, symbol, rpcUrls, explorerUrl, websiteUrl } = {}, context = {}) {
  const pick = resolveCustomSelection(
    {
      custom: true,
      chainId: chainId != null && chainId !== "" ? Number(chainId) : null,
      name: String(name || "").trim(),
      symbol: String(symbol || "").trim(),
      rpcUrls,
      explorerUrl: String(explorerUrl || "").trim() || null,
      websiteUrl: String(websiteUrl || "").trim() || null
    },
    context.chainlist,
    context.llamaChains || []
  );
  const hydrated = hydrateChainlist(context.chainlist);
  const chainlistMatched = Boolean(
    pick.chainId != null && hydrated?.byChainId?.get(String(pick.chainId))
  );
  const defiMatched = Boolean(pick.llamaChain);
  let rpcVerified = null;
  const rpcList = pick.rpcUrls || [];
  if (rpcList.length && pick.chainId != null) {
    for (const rpc of rpcList.slice(0, 2)) {
      const ok = await probeRpcChainId(rpc, pick.chainId);
      if (ok === true) {
        rpcVerified = true;
        break;
      }
      if (ok === false) rpcVerified = false;
    }
  }
  return {
    ...pick,
    rpcVerified,
    recognized: chainlistMatched || defiMatched || rpcVerified === true,
    sources: [
      chainlistMatched ? "chainlist" : null,
      defiMatched ? "defillama" : null,
      rpcVerified ? "rpc" : null
    ].filter(Boolean)
  };
}

async function probeRpcChainId(rpcUrl, expectedChainId) {
  const url = String(rpcUrl || "").trim();
  if (!url || expectedChainId == null) return null;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return false;
    const json = await response.json();
    const parsed = parseInt(String(json?.result || ""), 16);
    if (!Number.isFinite(parsed)) return false;
    return parsed === Number(expectedChainId);
  } catch {
    return null;
  }
}

module.exports = {
  MEMBERSHIP_LIMITS,
  MEME_COLD_MAX_MARKET_CAP_USD,
  chainLimitForTier,
  normalizeTier,
  buildChainWatchBoard,
  resolveChainWatchImport,
  probeRpcChainId,
  resolveCustomSelection,
  selectionKey,
  fetchGeckoTrending,
  fetchLlamaYieldAlpha,
  fetchAlphaTokensForChain,
  fetchProtocolsCatalog,
  resolveGeckoNetwork,
  hydrateChainlist,
  isEligibleColdMemeToken
};
