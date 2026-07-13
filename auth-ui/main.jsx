import React, { useCallback, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { PrivyProvider, usePrivy, useLogin } from "@privy-io/react-auth";

const PRIVY_APP_ID = "cmq8xavwq00dw0bjo5cj6slax";
const MEMBERSHIP_KEY = "chainhunter-membership-v1";

let membershipState = { tier: "free", limit: 0, active: false, plan: null, expiresAt: null };

function shortAddress(value) {
  const text = String(value || "");
  if (text.length < 12) return text;
  return `${text.slice(0, 6)}…${text.slice(-4)}`;
}

function getUserWalletAddress(user) {
  if (!user) return null;
  if (user.wallet?.address) return user.wallet.address;
  const linked = user.linkedAccounts || user.linked_accounts || [];
  const wallet = linked.find(
    item => item.type === "wallet" || item.type === "smart_wallet" || item.walletClientType
  );
  return wallet?.address || null;
}

function getUserLabel(user) {
  if (!user) return null;
  if (user.email?.address) return user.email.address;
  if (user.google?.email) return user.google.email;
  if (user.wallet?.address) return shortAddress(user.wallet.address);
  const linked = user.linkedAccounts || user.linked_accounts || [];
  const wallet = linked.find(
    item => item.type === "wallet" || item.type === "smart_wallet" || item.walletClientType
  );
  if (wallet?.address) return shortAddress(wallet.address);
  return shortAddress(user.id);
}

function formatMembershipExpiry(iso, membership) {
  if (membership?.permanent || membership?.plan === "permanent") return "永久有效";
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}

function membershipTierLabel(membership) {
  if (!membership?.active) return "普通用户";
  if (membership.permanent || membership.plan === "permanent") return "永久会员";
  if (membership.tier === "pro") return "Pro 会员";
  if (membership.plan === "monthly") return "月度会员";
  if (membership.plan === "quarterly") return "季度会员";
  if (membership.plan === "annual") return "年度会员";
  return "会员";
}

function membershipTierClass(membership) {
  if (!membership?.active) return "tier-free";
  if (membership.tier === "pro") return "tier-pro";
  if (membership.plan === "monthly") return "tier-monthly";
  if (membership.plan === "quarterly") return "tier-quarterly";
  if (membership.plan === "annual") return "tier-annual";
  return "tier-member";
}

function updateAuthButton(user) {
  const btn = document.querySelector("#auth-btn");
  if (!btn) return;

  btn.classList.remove("member", "tier-free", "tier-monthly", "tier-quarterly", "tier-annual", "tier-member");

  if (!user) {
    btn.textContent = "登录";
    btn.title = "登录 / 注册";
    return;
  }

  const tierLabel = membershipTierLabel(membershipState);
  const tierClass = membershipTierClass(membershipState);
  const userLabel = getUserLabel(user) || "已登录";
  btn.classList.add("member", tierClass);

  if (membershipState.active && (membershipState.permanent || membershipState.plan === "permanent")) {
    btn.innerHTML = `<span class="auth-tier-tag">${tierLabel}</span><span class="auth-tier-meta">永久有效</span>`;
    btn.title = `${tierLabel} · 永久有效 · ${userLabel}`;
    return;
  }

  if (membershipState.active && membershipState.expiresAt) {
    const expiry = formatMembershipExpiry(membershipState.expiresAt, membershipState);
    btn.innerHTML = `<span class="auth-tier-tag">${tierLabel}</span><span class="auth-tier-meta">${expiry} 到期</span>`;
    btn.title = `${tierLabel} · ${expiry} 到期 · ${userLabel}`;
    return;
  }

  btn.innerHTML = `<span class="auth-tier-tag">${tierLabel}</span><span class="auth-tier-meta">${userLabel}</span>`;
  btn.title = `${tierLabel} · ${userLabel}`;
}

function dispatchAuthChange(user) {
  window.dispatchEvent(
    new CustomEvent("chain-auth-change", {
      detail: { user, membership: membershipState }
    })
  );
}

async function refreshMembership(userId, walletAddress = null) {
  if (!userId && !walletAddress) {
    membershipState = { tier: "free", limit: 0, active: false, plan: null, expiresAt: null };
    dispatchAuthChange(null);
    return membershipState;
  }
  try {
    const params = new URLSearchParams();
    if (userId) params.set("userId", userId);
    if (walletAddress) params.set("walletAddress", walletAddress);
    const response = await fetch(`/api/membership/status?${params}`, { cache: "no-store" });
    const data = await response.json();
    if (response.ok) membershipState = data;
  } catch {
    const cached = localStorage.getItem(`${MEMBERSHIP_KEY}:${userId}`);
    if (cached) {
      try {
        membershipState = JSON.parse(cached);
      } catch {
        membershipState = { tier: "free", limit: 0, active: false, plan: null, expiresAt: null };
      }
    }
  }
  localStorage.setItem(`${MEMBERSHIP_KEY}:${userId || walletAddress}`, JSON.stringify(membershipState));
  return membershipState;
}

function showAccountMenu() {
  document.querySelector("#account-menu-modal")?.classList.remove("hidden");
}

function hideAccountMenu() {
  document.querySelector("#account-menu-modal")?.classList.add("hidden");
}

function AuthBridge() {
  const { ready, authenticated, user, logout, linkWallet, connectWallet } = usePrivy();
  const { login } = useLogin();
  const loginRef = useRef(login);
  const readyRef = useRef(ready);
  const authenticatedRef = useRef(authenticated);
  const userRef = useRef(user);
  loginRef.current = login;
  readyRef.current = ready;
  authenticatedRef.current = authenticated;
  userRef.current = user;

  const openPrivyLogin = useCallback(() => {
    loginRef.current?.();
  }, []);

  const handleLogout = useCallback(async () => {
    hideAccountMenu();
    try {
      await logout();
    } catch (error) {
      console.error("Logout failed", error);
    }
    membershipState = { tier: "free", limit: 0, active: false, plan: null, expiresAt: null };
    updateAuthButton(null);
    dispatchAuthChange(null);
  }, [logout]);

  useEffect(() => {
    if (!ready) return;
    const userId = user?.id || null;
    const walletAddress = getUserWalletAddress(user);
    refreshMembership(userId, walletAddress).then(() => {
      updateAuthButton(user);
      dispatchAuthChange(user);
    });
  }, [ready, authenticated, user]);

  useEffect(() => {
    if (!ready) return;

    window.ChainAuth = {
      get ready() {
        return ready;
      },
      get user() {
        return user || null;
      },
      get membership() {
        return membershipState;
      },
      getUserId: () => user?.id || null,
      getWalletAddress: () => getUserWalletAddress(user),
      getUserLabel: () => getUserLabel(user),
      isLoggedIn: () => Boolean(authenticated && user),
      isMember: () => Boolean(membershipState.active),
      memberTier: () => membershipState.tier || "free",
      memberLimit: () => membershipState.limit || 0,
      showLoginModal: openPrivyLogin,
      showAccountMenu,
      showMembershipModal: () => window.dispatchEvent(new CustomEvent("chain-show-membership")),
      refreshMembership: async () => {
        const next = await refreshMembership(user?.id || null, getUserWalletAddress(user));
        updateAuthButton(user);
        dispatchAuthChange(user);
        return next;
      },
      logout: handleLogout,
      linkWallet: () => {
        hideAccountMenu();
        linkWallet?.();
      },
      connectWallet: () => {
        hideAccountMenu();
        connectWallet?.();
      },
      switchWallet: () => {
        hideAccountMenu();
        connectWallet?.();
      }
    };

    window.dispatchEvent(new CustomEvent("chain-auth-ready"));

    const bindOnce = (id, handler) => {
      const el = document.querySelector(id);
      if (el && !el.dataset.privyBound) {
        el.dataset.privyBound = "1";
        el.addEventListener("click", handler);
      }
    };

    bindOnce("#account-logout-btn", handleLogout);
    bindOnce("#account-link-wallet-btn", () => {
      hideAccountMenu();
      linkWallet?.();
    });
    bindOnce("#account-switch-wallet-btn", () => {
      hideAccountMenu();
      connectWallet?.();
    });
    bindOnce("#account-membership-btn", () => {
      hideAccountMenu();
      window.dispatchEvent(new CustomEvent("chain-show-membership"));
    });
    bindOnce("#account-menu-close", hideAccountMenu);
  }, [ready, authenticated, user, openPrivyLogin, handleLogout, linkWallet, connectWallet]);

  useEffect(() => {
    const authBtn = document.querySelector("#auth-btn");
    if (!authBtn || authBtn.dataset.privyBound) return undefined;
    authBtn.dataset.privyBound = "1";

    const handleAuthClick = () => {
      if (!readyRef.current) {
        authBtn.textContent = "初始化中…";
        window.setTimeout(() => updateAuthButton(userRef.current), 1200);
        return;
      }
      if (!authenticatedRef.current || !userRef.current) {
        openPrivyLogin();
        return;
      }
      showAccountMenu();
    };

    authBtn.addEventListener("click", handleAuthClick);
    return () => authBtn.removeEventListener("click", handleAuthClick);
  }, [openPrivyLogin]);

  return null;
}

function App() {
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ["email", "google", "wallet"],
        appearance: {
          theme: "dark",
          showWalletLoginFirst: true
        },
        embeddedWallets: {
          ethereum: { createOnLogin: "users-without-wallets" },
          solana: { createOnLogin: "users-without-wallets" }
        }
      }}
    >
      <AuthBridge />
    </PrivyProvider>
  );
}

function mountPrivyApp() {
  const rootEl = document.getElementById("privy-root");
  if (rootEl) {
    createRoot(rootEl).render(<App />);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountPrivyApp);
} else {
  mountPrivyApp();
}
