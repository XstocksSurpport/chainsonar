const PLANS = {
  monthly: { id: "monthly", label: "月卡", priceUsd: 6.66, tier: "member", days: 30 },
  quarterly: { id: "quarterly", label: "季度卡", priceUsd: 16.66, tier: "member", days: 90 },
  annual: { id: "annual", label: "年卡", priceUsd: 66.66, tier: "member", days: 365 }
};

let paymentConfig = null;
let selectedPlanId = "monthly";
let selectedPayNetwork = "eth";
let selectedStablecoin = "usdc";

function $(selector) {
  return document.querySelector(selector);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortAddress(value) {
  const text = String(value || "");
  if (text.length < 12) return text;
  return `${text.slice(0, 6)}…${text.slice(-4)}`;
}

function showModal(id) {
  $(id)?.classList.remove("hidden");
}

function hideModal(id) {
  $(id)?.classList.add("hidden");
}

function planMap() {
  const plans = paymentConfig?.plans || Object.values(PLANS);
  return Object.fromEntries(plans.map(plan => [plan.id, plan]));
}

function networkMap() {
  const networks = paymentConfig?.payment?.networks || [];
  return Object.fromEntries(networks.map(net => [net.id, net]));
}

function treasuryAddress() {
  return paymentConfig?.treasuryEvm || paymentConfig?.payment?.treasuryEvm || "";
}

function currentNetwork() {
  return networkMap()[selectedPayNetwork] || null;
}

function currentStablecoin() {
  const net = currentNetwork();
  if (!net?.stablecoins?.length) return null;
  return net.stablecoins.find(item => item.id === selectedStablecoin) || net.stablecoins[0];
}

async function ensurePaymentConfig() {
  if (paymentConfig) return paymentConfig;
  const userId = window.ChainAuth?.getUserId?.();
  const url = userId
    ? `/api/membership/status?userId=${encodeURIComponent(userId)}`
    : "/api/membership/status?userId=guest";
  const response = await fetch(url, { cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "无法加载支付配置");
  paymentConfig = {
    treasuryEvm: data.catalog?.treasuryEvm,
    plans: data.catalog?.plans || Object.values(PLANS),
    payment: data.catalog?.payment || { networks: [] }
  };
  const firstNet = paymentConfig.payment.networks[0];
  if (firstNet && !networkMap()[selectedPayNetwork]) {
    selectedPayNetwork = firstNet.id;
  }
  const stable = currentStablecoin();
  if (stable) selectedStablecoin = stable.id;
  return paymentConfig;
}

function renderMembershipPlans() {
  const select = $("#membership-plan-select");
  if (!select) return;
  const plans = planMap();
  select.innerHTML = Object.values(plans)
    .map(
      plan =>
        `<option value="${escapeHtml(plan.id)}"${selectedPlanId === plan.id ? " selected" : ""}>${escapeHtml(plan.label)} · $${plan.priceUsd}</option>`
    )
    .join("");
  select.value = selectedPlanId;
}

function renderPayNetworks() {
  const select = $("#membership-network-select");
  if (!select) return;
  const networks = paymentConfig?.payment?.networks || [];
  select.innerHTML = networks
    .map(
      net =>
        `<option value="${escapeHtml(net.id)}"${selectedPayNetwork === net.id ? " selected" : ""}>${escapeHtml(net.label)}</option>`
    )
    .join("");
  if (!networks.some(net => net.id === selectedPayNetwork) && networks[0]) {
    selectedPayNetwork = networks[0].id;
  }
  select.value = selectedPayNetwork;
}

function renderPayStablecoins() {
  const select = $("#membership-stablecoin-select");
  const field = $("#membership-stablecoin-field");
  const net = currentNetwork();
  const coins = net?.stablecoins || [];
  if (!select || !field) return;

  if (!coins.length) {
    field.classList.add("hidden");
    select.innerHTML = "";
    return;
  }

  field.classList.remove("hidden");
  if (!coins.some(item => item.id === selectedStablecoin)) {
    selectedStablecoin = coins[0].id;
  }
  select.innerHTML = coins
    .map(
      coin =>
        `<option value="${escapeHtml(coin.id)}"${selectedStablecoin === coin.id ? " selected" : ""}>${escapeHtml(coin.symbol)}</option>`
    )
    .join("");
  select.value = selectedStablecoin;
}

function updatePaymentSummary() {
  const plan = planMap()[selectedPlanId];
  const net = currentNetwork();
  const coin = currentStablecoin();
  const summary = $("#membership-pay-summary");
  if (!summary || !plan || !net) return;
  const treasury = treasuryAddress();
  if (coin) {
    summary.textContent = `${plan.label} · $${plan.priceUsd} · ${net.label} · ${coin.symbol} → ${shortAddress(treasury)}`;
    return;
  }
  summary.textContent = `${plan.label} · $${plan.priceUsd} · ${net.label} · ${net.symbol} 原生币 → ${shortAddress(treasury)}`;
}

function resetMembershipPayStatus() {
  const status = $("#membership-pay-status");
  if (!status) return;
  status.textContent = "";
  status.classList.remove("error");
}

function hideMembershipModal() {
  hideModal("#membership-modal");
  resetMembershipPayStatus();
}

async function showMembershipModal() {
  if (!window.ChainAuth?.isLoggedIn?.()) {
    window.ChainAuth?.showLoginModal?.();
    return;
  }
  resetMembershipPayStatus();
  try {
    await ensurePaymentConfig();
    renderMembershipPlans();
    renderPayNetworks();
    renderPayStablecoins();
    updatePaymentSummary();
    showModal("#membership-modal");
  } catch (error) {
    const status = $("#membership-pay-status");
    if (status) {
      status.textContent = error.message || "支付配置加载失败";
      status.classList.add("error");
    }
    showModal("#membership-modal");
  }
}

function stableAmountHex(priceUsd, decimals) {
  const scale = 10 ** Number(decimals || 6);
  const amount = BigInt(Math.round(Number(priceUsd) * scale));
  return `0x${amount.toString(16).padStart(64, "0")}`;
}

function encodeErc20Transfer(to, amountHex) {
  const address = to.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  return `0xa9059cbb${address}${amountHex.replace(/^0x/, "")}`;
}

async function switchEvmNetwork(network) {
  const ethereum = window.ethereum;
  if (!ethereum) throw new Error("未检测到浏览器钱包");
  try {
    await ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: network.chainId }] });
  } catch (error) {
    if (error?.code !== 4902) throw error;
    await ethereum.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: network.chainId,
          chainName: network.label,
          nativeCurrency: { name: network.symbol, symbol: network.symbol, decimals: 18 },
          rpcUrls: network.rpcUrls?.length ? network.rpcUrls : ["https://rpc.ankr.com/eth"]
        }
      ]
    });
  }
}

async function payWithEvmWallet(plan, network, stablecoin) {
  const ethereum = window.ethereum;
  if (!ethereum) throw new Error("未检测到浏览器钱包");
  await switchEvmNetwork(network);
  const [from] = await ethereum.request({ method: "eth_requestAccounts" });
  const treasury = treasuryAddress();
  if (!treasury) throw new Error("收款地址未配置");

  let txHash = null;
  if (stablecoin?.address) {
    const data = encodeErc20Transfer(treasury, stableAmountHex(plan.priceUsd, stablecoin.decimals));
    txHash = await ethereum.request({
      method: "eth_sendTransaction",
      params: [{ from, to: stablecoin.address, data }]
    });
  } else {
    const value = BigInt(Math.round(plan.priceUsd * 1e14));
    txHash = await ethereum.request({
      method: "eth_sendTransaction",
      params: [{ from, to: treasury, value: `0x${value.toString(16)}` }]
    });
  }

  return {
    txHash,
    walletAddress: from,
    network: network.id,
    stablecoin: stablecoin?.id || null
  };
}

async function confirmMembershipPayment() {
  const plan = planMap()[selectedPlanId];
  if (!plan) return;
  const status = $("#membership-pay-status");
  if (status) status.textContent = "正在唤起钱包…";
  try {
    await ensurePaymentConfig();
    const network = currentNetwork();
    if (!network) throw new Error("请选择支付网络");
    const stablecoin = currentStablecoin();
    if (!stablecoin && !(network.stablecoins || []).length) {
      // native fallback for chains without listed stables
    } else if (!stablecoin) {
      throw new Error("请选择支付代币");
    }
    const payment = await payWithEvmWallet(plan, network, stablecoin);
    const response = await fetch("/api/membership/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: window.ChainAuth?.getUserId?.(),
        planId: plan.id,
        txHash: payment.txHash,
        network: payment.network,
        stablecoin: payment.stablecoin,
        walletAddress: payment.walletAddress
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "激活失败");
    hideMembershipModal();
    await window.ChainAuth?.refreshMembership?.();
    window.dispatchEvent(new CustomEvent("chain-open-watch-push"));
    if (status) status.textContent = "支付成功，会员已开通 · 请配置推送";
  } catch (error) {
    if (status) {
      status.textContent = error.message || "支付失败";
      status.classList.add("error");
    }
  }
}

function bindMembershipUi() {
  const modal = $("#membership-modal");

  $("#membership-plan-select")?.addEventListener("change", event => {
    selectedPlanId = event.target.value;
    updatePaymentSummary();
  });
  $("#membership-network-select")?.addEventListener("change", event => {
    selectedPayNetwork = event.target.value;
    renderPayStablecoins();
    updatePaymentSummary();
  });
  $("#membership-stablecoin-select")?.addEventListener("change", event => {
    selectedStablecoin = event.target.value;
    updatePaymentSummary();
  });
  $("#membership-modal-close")?.addEventListener("click", hideMembershipModal);
  $("#membership-cancel-btn")?.addEventListener("click", hideMembershipModal);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && modal && !modal.classList.contains("hidden")) {
      hideMembershipModal();
    }
  });
  $("#membership-pay-btn")?.addEventListener("click", confirmMembershipPayment);
  $("#watch-upgrade-btn")?.addEventListener("click", showMembershipModal);
  window.addEventListener("chain-show-membership", showMembershipModal);
  window.addEventListener("chain-hide-membership", hideMembershipModal);
}

bindMembershipUi();
