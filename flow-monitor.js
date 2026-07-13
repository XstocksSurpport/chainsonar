const { EventEmitter } = require("node:events");

const SURGE_THRESHOLD_PCT = 30;
const DEFAULT_WINDOW_MS = 15 * 60_000;

const MODULES = Object.freeze({
  bridge: "bridge",
  dex: "dex",
  lp: "lp",
  meme: "meme"
});

const EVENT_SIGNATURES = Object.freeze({
  uniswapV2PairCreated: "PairCreated(address,address,address,uint256)",
  uniswapV3PoolCreated: "PoolCreated(address,address,uint24,int24,address)",
  uniswapV3IncreaseLiquidity: "IncreaseLiquidity(uint256,uint128,uint256,uint256)",
  uniswapV3Mint: "Mint(address,address,int24,int24,uint128,uint256,uint256)",
  bridgeDeposit: "Deposit(address,address,uint256)",
  bridgeSend: "Send(address,address,uint256)",
  bridgeLock: "Lock(address,address,uint256)",
  bridgeMint: "Mint(address,address,uint256)",
  bridgeRelease: "Release(address,address,uint256)"
});

const KNOWN_TOPIC0 = Object.freeze({
  uniswapV2PairCreated: "0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9"
});

const DEFAULT_PROTOCOLS = Object.freeze({
  dexFactories: [
    "uniswap-v2",
    "uniswap-v3",
    "aerodrome",
    "camelot",
    "pancake",
    "raydium",
    "meteora",
    "orca"
  ],
  bridges: [
    "cctp",
    "layerzero",
    "hyperlane",
    "across",
    "relay",
    "debridge",
    "stargate",
    "axelar",
    "wormhole",
    "circle"
  ]
});

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pctChange(current, baseline) {
  const cur = num(current);
  const base = num(baseline);
  if (base <= 0 || cur <= 0) return null;
  return ((cur - base) / base) * 100;
}

function buildListenerPlan(chains = []) {
  return (chains || [])
    .filter(chain => chain?.name && (chain.websocketRpcUrl || chain.rpcUrl || chain.chainId))
    .map(chain => ({
      chainName: chain.name,
      chainId: chain.chainId || null,
      listenerId: `listener:${normalizeName(chain.name || chain.chainId)}`,
      modules: {
        bridge: {
          isolated: true,
          protocols: DEFAULT_PROTOCOLS.bridges,
          watches: ["deposit", "bridge", "send", "lock", "mint", "release"]
        },
        dex: {
          isolated: true,
          protocols: DEFAULT_PROTOCOLS.dexFactories,
          watches: ["Factory", "Router"]
        },
        lp: {
          isolated: true,
          protocols: DEFAULT_PROTOCOLS.dexFactories,
          watches: ["PairCreated", "PoolCreated", "IncreaseLiquidity", "Mint"]
        },
        meme: {
          isolated: true,
          watches: ["price", "holders", "volume"]
        }
      }
    }));
}

function normalizeFlowEvent(event = {}) {
  const module = event.module || event.type;
  return {
    module,
    chainName: event.chainName || event.chain || "unknown",
    protocol: event.protocol || event.bridge || event.dex || "unknown",
    eventName: event.eventName || event.event || "unknown",
    amountUsd: num(event.amountUsd ?? event.valueUsd ?? event.liquidityUsd),
    txHash: event.txHash || event.transactionHash || null,
    blockNumber: event.blockNumber || null,
    timestamp: event.timestamp || event.time || new Date().toISOString(),
    sourceUrl: event.sourceUrl || null
  };
}

function aggregateByChainProtocol(events = [], { module, windowMs = DEFAULT_WINDOW_MS, now = Date.now() } = {}) {
  const since = now - windowMs;
  const buckets = new Map();
  for (const raw of events || []) {
    const event = normalizeFlowEvent(raw);
    if (module && event.module !== module) continue;
    const ts = Date.parse(event.timestamp);
    if (Number.isFinite(ts) && ts < since) continue;
    const key = `${normalizeName(event.chainName)}:${normalizeName(event.protocol)}:${event.module}`;
    const current = buckets.get(key) || {
      module: event.module,
      chainName: event.chainName,
      protocol: event.protocol,
      eventNames: new Set(),
      amountUsd: 0,
      count: 0,
      latestTxHash: null,
      sourceUrl: event.sourceUrl
    };
    current.amountUsd += event.amountUsd;
    current.count += 1;
    current.latestTxHash = event.txHash || current.latestTxHash;
    current.sourceUrl = event.sourceUrl || current.sourceUrl;
    current.eventNames.add(event.eventName);
    buckets.set(key, current);
  }
  return [...buckets.values()].map(item => ({
    ...item,
    eventNames: [...item.eventNames]
  }));
}

function buildFlowAnomalyRows({
  bridgeEvents = [],
  baselines = {},
  llamaChains = [],
  windowMs = DEFAULT_WINDOW_MS,
  now = Date.now()
} = {}) {
  const chainMeta = new Map((llamaChains || []).map(chain => [normalizeName(chain.name), chain]));
  const bridgeBuckets = aggregateByChainProtocol(bridgeEvents, { module: MODULES.bridge, windowMs, now });
  const rows = [];

  for (const bucket of bridgeBuckets) {
    const key = `${normalizeName(bucket.chainName)}:${normalizeName(bucket.protocol)}:${bucket.module}`;
    const baseline = num(baselines[key] ?? baselines.bridge ?? 0);
    const change1dPct = pctChange(bucket.amountUsd, baseline);
    if (change1dPct == null || change1dPct < SURGE_THRESHOLD_PCT) continue;
    const meta = chainMeta.get(normalizeName(bucket.chainName));
    rows.push({
      chainName: meta?.name || bucket.chainName,
      chainSymbol: meta?.tokenSymbol || bucket.chainName,
      chainId: meta?.chainId || null,
      chainTvl: num(meta?.tvl),
      coldTier: num(meta?.tvl) < 500_000_000 ? "cold" : "major",
      metric: "Bridge Inflow",
      signalKind: "bridge",
      entityName: bucket.protocol,
      change1dPct,
      valueUsd: bucket.amountUsd,
      eventCount: bucket.count,
      eventNames: bucket.eventNames,
      latestTxHash: bucket.latestTxHash,
      source: "chain-event-listener",
      sourceUrl: bucket.sourceUrl || `https://defillama.com/chain/${encodeURIComponent(bucket.chainName)}`,
      reason: "跨链桥资金流入异常放大",
      headline: `${bucket.chainName} · ${bucket.protocol} 跨链流入 +${change1dPct.toFixed(1)}%`,
      push: true,
      detectedAt: new Date(now).toISOString()
    });
  }

  return rows.sort((a, b) => b.change1dPct - a.change1dPct || b.valueUsd - a.valueUsd);
}

class FlowMonitorRuntime extends EventEmitter {
  constructor({ chains = [], baselines = {} } = {}) {
    super();
    this.plan = buildListenerPlan(chains);
    this.baselines = baselines;
    this.bridgeEvents = [];
    this.lpEvents = [];
  }

  ingest(event) {
    const normalized = normalizeFlowEvent(event);
    if (normalized.module === MODULES.bridge) this.bridgeEvents.push(normalized);
    if (normalized.module === MODULES.lp) this.lpEvents.push(normalized);
    this.emit("event", normalized);
    return normalized;
  }

  snapshot(options = {}) {
    return buildFlowAnomalyRows({
      bridgeEvents: this.bridgeEvents,
      lpEvents: this.lpEvents,
      baselines: this.baselines,
      ...options
    });
  }
}

module.exports = {
  SURGE_THRESHOLD_PCT,
  DEFAULT_WINDOW_MS,
  MODULES,
  EVENT_SIGNATURES,
  KNOWN_TOPIC0,
  DEFAULT_PROTOCOLS,
  buildListenerPlan,
  normalizeFlowEvent,
  aggregateByChainProtocol,
  buildFlowAnomalyRows,
  FlowMonitorRuntime
};
