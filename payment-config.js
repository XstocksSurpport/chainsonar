const TREASURY_EVM = "0x9B99E3bE09489A8A30362d896f59cE2011d328F6";

const PAY_NETWORKS = {
  eth: {
    id: "eth",
    label: "Ethereum",
    type: "evm",
    chainId: "0x1",
    symbol: "ETH",
    rpcUrls: ["https://ethereum.publicnode.com"],
    blockExplorer: "https://etherscan.io",
    stablecoins: [
      { id: "usdc", symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
      { id: "usdt", symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
      { id: "dai", symbol: "DAI", address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", decimals: 18 }
    ]
  },
  base: {
    id: "base",
    label: "Base",
    type: "evm",
    chainId: "0x2105",
    symbol: "ETH",
    rpcUrls: ["https://mainnet.base.org"],
    blockExplorer: "https://basescan.org",
    stablecoins: [
      { id: "usdc", symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
      { id: "usdbc", symbol: "USDbC", address: "0xd9aAEc86B65D86f651A7942765A3d96E9a7AefFc", decimals: 6 }
    ]
  },
  arbitrum: {
    id: "arbitrum",
    label: "Arbitrum",
    type: "evm",
    chainId: "0xa4b1",
    symbol: "ETH",
    rpcUrls: ["https://arb1.arbitrum.io/rpc"],
    blockExplorer: "https://arbiscan.io",
    stablecoins: [
      { id: "usdc", symbol: "USDC", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
      { id: "usdt", symbol: "USDT", address: "0xFd086bC7CD5C761DAb46ED2486C6d0936C435C30", decimals: 6 },
      { id: "dai", symbol: "DAI", address: "0xDA10009cBd5D07dd0Cecc66156FC231dF81F8c1", decimals: 18 }
    ]
  },
  polygon: {
    id: "polygon",
    label: "Polygon",
    type: "evm",
    chainId: "0x89",
    symbol: "POL",
    rpcUrls: ["https://polygon-rpc.com"],
    blockExplorer: "https://polygonscan.com",
    stablecoins: [
      { id: "usdc", symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
      { id: "usdt", symbol: "USDT", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6 },
      { id: "dai", symbol: "DAI", address: "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063", decimals: 18 }
    ]
  },
  optimism: {
    id: "optimism",
    label: "Optimism",
    type: "evm",
    chainId: "0xa",
    symbol: "ETH",
    rpcUrls: ["https://mainnet.optimism.io"],
    blockExplorer: "https://optimistic.etherscan.io",
    stablecoins: [
      { id: "usdc", symbol: "USDC", address: "0x0b2C639c533813f4Aa9D7837AAfA934849169463", decimals: 6 },
      { id: "usdt", symbol: "USDT", address: "0x94b008aA0059c8e435338006861C0155E3e0", decimals: 6 },
      { id: "dai", symbol: "DAI", address: "0xDA10009cBd5D07dd0Cecc66156FC231dF81F8c1", decimals: 18 }
    ]
  },
  bnb: {
    id: "bnb",
    label: "BNB Chain",
    type: "evm",
    chainId: "0x38",
    symbol: "BNB",
    rpcUrls: ["https://bsc-dataseed.binance.org"],
    blockExplorer: "https://bscscan.com",
    stablecoins: [
      { id: "usdc", symbol: "USDC", address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
      { id: "usdt", symbol: "USDT", address: "0x55d398326f99059fF775485246999027B3197955", decimals: 18 },
      { id: "dai", symbol: "DAI", address: "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3", decimals: 18 }
    ]
  },
  avalanche: {
    id: "avalanche",
    label: "Avalanche C-Chain",
    type: "evm",
    chainId: "0xa86a",
    symbol: "AVAX",
    rpcUrls: ["https://api.avax.network/ext/bc/C/rpc"],
    blockExplorer: "https://snowtrace.io",
    stablecoins: [
      { id: "usdc", symbol: "USDC", address: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c9a224", decimals: 6 },
      { id: "usdt", symbol: "USDT", address: "0x9702230A8Ea53601f5c6243638cE6b6D9e7C2C", decimals: 6 },
      { id: "dai", symbol: "DAI", address: "0xd586E7F844cEa2F87f50152665bcbc2C279D751A", decimals: 18 }
    ]
  },
  robinhood: {
    id: "robinhood",
    label: "Robinhood Chain",
    type: "evm",
    chainId: "0xb625",
    symbol: "ETH",
    rpcUrls: ["https://rpc.ankr.com/eth"],
    blockExplorer: null,
    stablecoins: []
  }
};

function paymentCatalog() {
  return {
    treasuryEvm: TREASURY_EVM,
    policy: "支持 USDT / USDC / DAI 等主流稳定币，按所选公链支付至统一收款地址。",
    networks: Object.values(PAY_NETWORKS).map(net => ({
      id: net.id,
      label: net.label,
      chainId: net.chainId,
      symbol: net.symbol,
      rpcUrls: net.rpcUrls || [],
      stablecoins: (net.stablecoins || []).map(coin => ({
        id: coin.id,
        symbol: coin.symbol,
        address: coin.address,
        decimals: coin.decimals
      }))
    }))
  };
}

function getPayNetwork(networkId) {
  return PAY_NETWORKS[networkId] || null;
}

function getStablecoin(networkId, stablecoinId) {
  const net = getPayNetwork(networkId);
  if (!net) return null;
  return (net.stablecoins || []).find(item => item.id === stablecoinId) || null;
}

module.exports = {
  TREASURY_EVM,
  PAY_NETWORKS,
  paymentCatalog,
  getPayNetwork,
  getStablecoin
};
