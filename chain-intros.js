function normalizeKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

const BY_CHAIN_ID = {
  160: "Armonia 多链生态的首条 EVM 子链，由 Armonia 团队推出。",
  333: "以太坊去中心化存储网络 EthStorage 主网。",
  529: "Firechain 团队推出的 EVM 公链。",
  1130: "DeFiChain 基金会推出的 EVM 兼容主网。",
  1155: "ConsenSys 等投资的 InfoFi 信任层 L3，Intuition 团队推出。",
  2045: "AIW3 团队推出的 AI 原生链上执行层公链。",
  266: "Ankr 推出的 AI x Web3 Layer 1 公链 Neura。",
  486: "Standard Protocol 团队推出的自托管稳定币协议公链。",
  1732: "Fuga 团队推出的 EVM 主网。",
  2332: "Soma Network 团队推出的社交商务 EVM 公链。",
  8282: "韩国 Wemade 推出的韩元稳定币专用 Layer 1。",
  161212: "PlayFi 团队推出的直播内容 zkEVM 公链。",
  3332: "以太坊去中心化存储 Layer 2，EthStorage 团队推出。",
  36900: "阿布扎比 ADI Foundation 推出的机构级 Layer 2。",
  4663: "Robinhood 证券交易平台推出的 Layer 2 公链。",
  11811: "ARK.io 开源区块链生态的主网。",
  60186: "EBLA 团队推出的 EVM 主网。"
};

const BY_KEY = {
  aiw3mainnet: "AIW3 团队推出的 AI 原生链上执行层公链。",
  aiw3: "AIW3 团队推出的 AI 原生链上执行层公链。",
  neuramainnet: "Ankr 推出的 AI x Web3 Layer 1 公链 Neura。",
  neura: "Ankr 推出的 AI x Web3 Layer 1 公链 Neura。",
  playfimainnet: "PlayFi 团队推出的直播内容 zkEVM 公链。",
  playfi: "PlayFi 团队推出的直播内容 zkEVM 公链。",
  somanetworkmainnet: "Soma Network 团队推出的社交商务 EVM 公链。",
  somanetwork: "Soma Network 团队推出的社交商务 EVM 公链。",
  stablenetmainnet: "韩国 Wemade 推出的韩元稳定币专用 Layer 1。",
  stablenet: "韩国 Wemade 推出的韩元稳定币专用 Layer 1。",
  standardmainnet: "Standard Protocol 团队推出的自托管稳定币协议公链。",
  standardprotocol: "Standard Protocol 团队推出的自托管稳定币协议公链。",
  fugamainnet: "Fuga 团队推出的 EVM 主网。",
  fuga: "Fuga 团队推出的 EVM 主网。",
  arkmainnet: "ARK.io 开源区块链生态的主网。",
  armoniaevachainmainnet: "Armonia 多链生态的首条 EVM 子链，由 Armonia 团队推出。",
  armoniaeva: "Armonia 多链生态的首条 EVM 子链，由 Armonia 团队推出。",
  defichainevmnetworkmainnet: "DeFiChain 基金会推出的 EVM 兼容主网。",
  defichain: "DeFiChain 基金会推出的比特币 DeFi 公链。",
  eblamainnet: "EBLA 团队推出的 EVM 主网。",
  ethstoragemainnet: "以太坊去中心化存储网络 EthStorage 主网。",
  ethstoragel2mainnet: "以太坊去中心化存储 Layer 2，EthStorage 团队推出。",
  ethstorage: "以太坊去中心化存储 Layer 2，EthStorage 团队推出。",
  firechainmainnet: "Firechain 团队推出的 EVM 公链。",
  robinhoodchain: "Robinhood 证券交易平台推出的 Layer 2 公链。",
  robinhood: "Robinhood 证券交易平台推出的 Layer 2 公链。",
  adi: "阿布扎比 ADI Foundation 推出的机构级 Layer 2。",
  adichain: "阿布扎比 ADI Foundation 推出的机构级 Layer 2。",
  anubis: "Anubis 团队推出的新兴 EVM 公链。",
  cookiechain: "Cookie3 / Cookie DAO 的 Web3 营销数据公链。",
  bittensor: "去中心化 AI 训练网络 Bittensor 的原生链。",
  intuition: "ConsenSys 等投资的 InfoFi 信任层 L3，Intuition 团队推出。",
  megaeth: "MegaETH 团队推出的高性能以太坊 Layer 2。",
  monad: "Monad Labs 推出的高性能 EVM Layer 1。",
  plasma: "Plasma 团队推出的稳定币支付公链。",
  stable: "稳定币基础设施公链 Stable 网络。",
  base: "Coinbase 推出的以太坊 Layer 2。",
  ethereum: "以太坊基金会主导的智能合约公链。",
  solana: "Solana Labs 主导的高性能公链。",
  arbitrum: "Offchain Labs 推出的以太坊 Layer 2。",
  optimism: "Optimism Foundation 推出的以太坊 Layer 2。",
  polygon: "Polygon Labs 推出的以太坊侧链 / Layer 2 生态。",
  avalanche: "Ava Labs 推出的 Avalanche 公链。",
  bnbchain: "币安推出的 BNB Smart Chain。",
  bsc: "币安推出的 BNB Smart Chain。",
  tron: "波场 TRON 基金会主导的公链。",
  sui: "Mysten Labs 推出的 Move 公链。",
  aptos: "Aptos Labs 推出的 Move 公链。",
  linea: "ConsenSys 推出的以太坊 Layer 2 Linea。",
  scroll: "Scroll 团队推出的以太坊 zkRollup。",
  zksyncera: "Matter Labs 推出的 ZKsync Era Layer 2。",
  blast: "Blast 团队推出的以太坊 Layer 2。",
  mantle: "Mantle 生态推出的模块化 Layer 2。",
  ton: "Telegram 生态关联的 TON 区块链。",
  berachain: "Berachain 团队推出的 DeFi 原生 Layer 1。",
  hyperliquid: "Hyperliquid 团队推出的链上衍生品 L1。",
  hyperliquidl1: "Hyperliquid 团队推出的链上衍生品 L1。",
  xo: "XO 团队推出的新兴公链。"
};

const NAME_HINTS = [
  [/robinhood/i, "Robinhood 证券交易平台推出的 Layer 2 公链。"],
  [/neura/i, "Ankr 推出的 AI x Web3 Layer 1 公链 Neura。"],
  [/playfi/i, "PlayFi 团队推出的直播内容 zkEVM 公链。"],
  [/soma\s*network/i, "Soma Network 团队推出的社交商务 EVM 公链。"],
  [/stablenet/i, "韩国 Wemade 推出的韩元稳定币专用 Layer 1。"],
  [/aiw3/i, "AIW3 团队推出的 AI 原生链上执行层公链。"],
  [/cookie/i, "Cookie3 / Cookie DAO 的 Web3 营销数据公链。"],
  [/bittensor/i, "去中心化 AI 训练网络 Bittensor 的原生链。"],
  [/intuition/i, "ConsenSys 等投资的 InfoFi 信任层 L3，Intuition 团队推出。"],
  [/ethstorage/i, "以太坊去中心化存储 Layer 2，EthStorage 团队推出。"],
  [/defichain/i, "DeFiChain 基金会推出的 DeFi 公链。"],
  [/armonia/i, "Armonia 多链区块链生态。"],
  [/plasma/i, "Plasma 团队推出的稳定币支付公链。"],
  [/monad/i, "Monad Labs 推出的高性能 EVM Layer 1。"],
  [/megaeth/i, "MegaETH 团队推出的高性能以太坊 Layer 2。"],
  [/campnetwork/i, "Camp Network 团队推出的创作者经济公链。"]
];

function inferIntroFromName(name) {
  const label = String(name || "");
  for (const [pattern, intro] of NAME_HINTS) {
    if (pattern.test(label)) return intro;
  }
  const cleaned = label
    .replace(/\b(mainnet|testnet|network|chain|l2|l3)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "新兴公链项目。";
  if (/chain$/i.test(label) || /network$/i.test(label)) {
    return `${cleaned} 团队推出的公链。`;
  }
  return `${cleaned} 推出的区块链网络。`;
}

function resolveChainIntro({ name, chainId, title, infoURL } = {}) {
  if (chainId != null && BY_CHAIN_ID[Number(chainId)]) {
    return BY_CHAIN_ID[Number(chainId)];
  }
  const keys = [normalizeKey(name), normalizeKey(title)].filter(Boolean);
  for (const key of keys) {
    if (BY_KEY[key]) return BY_KEY[key];
    for (const [mapKey, intro] of Object.entries(BY_KEY)) {
      if (key.includes(mapKey) || mapKey.includes(key)) return intro;
    }
  }
  if (infoURL) {
    try {
      const host = new URL(infoURL).hostname.replace(/^www\./, "");
      const brand = host.split(".")[0];
      if (brand && brand.length > 2 && !["github", "chainlist", "explorer"].includes(brand)) {
        const pretty = brand.charAt(0).toUpperCase() + brand.slice(1);
        return `${pretty} 推出的区块链网络。`;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return inferIntroFromName(name || title);
}

module.exports = {
  resolveChainIntro,
  normalizeKey
};
