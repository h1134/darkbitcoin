/**
 * Cross-browser account persistence.
 * Server (Postgres + disk file) is the source of truth.
 * localStorage is only a cache for the current device.
 */

export type AccountSnapshot = {
  email?: string;
  username?: string;
  name?: string;
  balance?: number | string;
  minedAmount?: number | string;
  plan?: string;
  role?: string;
  isVIP?: boolean;
  phone?: string;
  address?: string;
  country?: string;
  profileImage?: string;
  idImage?: string;
  kycVerified?: boolean;
  securityCode?: string;
  history?: any[];
  [key: string]: any;
};

function num(v: any, fallback = 0) {
  const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : fallback;
}

export function accountKey(user: AccountSnapshot | null | undefined) {
  if (!user) return "";
  return String(user.email || user.username || user.name || "").trim().toLowerCase();
}

function writeJson(key: string, value: any) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function writeBalance(key: string, wallet: number) {
  try {
    const all = JSON.parse(localStorage.getItem("darkbitcoin_balances_v2") || "{}");
    all[key] = Number(wallet.toFixed(8));
    localStorage.setItem("darkbitcoin_balances_v2", JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

function writeMining(key: string, mining: number) {
  try {
    localStorage.setItem(`darkbitcoin_mining_v3_${key}`, String(Number(mining.toFixed(8))));
  } catch {
    /* ignore */
  }
}

function readBalance(key: string) {
  try {
    const all = JSON.parse(localStorage.getItem("darkbitcoin_balances_v2") || "{}");
    const n = Number(all[key]);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function readMining(key: string) {
  try {
    const n = Number(localStorage.getItem(`darkbitcoin_mining_v3_${key}`));
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** Push full snapshot to server — retries, returns success flag */
export async function syncAccountToServerAsync(snapshot: AccountSnapshot): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const email = String(snapshot.email || "").trim().toLowerCase();
  if (!email || !email.includes("@")) return false;
  const balance = num(snapshot.balance, 0);
  const mined = num(snapshot.minedAmount, 0);
  const payload = {
    email,
    balance,
    mined,
    state: {
      ...snapshot,
      email,
      balance: balance.toFixed(8),
      minedAmount: mined.toFixed(8),
    },
  };
  const body = JSON.stringify(payload);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("/api/account/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        try {
          localStorage.removeItem("darkbitcoin_server_flush");
        } catch {
          /* ignore */
        }
        return true;
      }
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
  }
  try {
    localStorage.setItem("darkbitcoin_server_flush", body);
  } catch {
    /* ignore */
  }
  return false;
}

/** Fire-and-forget wrapper */
export function syncAccountToServer(snapshot: AccountSnapshot) {
  void syncAccountToServerAsync(snapshot);
}

export function flushPendingAccountSync() {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem("darkbitcoin_server_flush");
    if (!raw) return;
    void fetch("/api/account/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw,
      keepalive: true,
      cache: "no-store",
    }).then((r) => {
      if (r.ok) localStorage.removeItem("darkbitcoin_server_flush");
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

export async function pullAccountFromServer(emailRaw: string): Promise<AccountSnapshot | null> {
  const email = String(emailRaw || "").trim().toLowerCase();
  if (!email || typeof window === "undefined") return null;
  try {
    const res = await fetch(`/api/account/state?email=${encodeURIComponent(email)}&t=${Date.now()}`, {
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success || !data.found || !data.state) return null;
    const state = data.state;
    return {
      ...state,
      email,
      balance: num(state.balance, 0),
      minedAmount: num(state.minedAmount ?? state.mined, 0),
    };
  } catch {
    return null;
  }
}

/**
 * Write local cache + ALWAYS push to server.
 * Call this after every balance / profile change.
 */
export function persistAccountChanges(
  user: AccountSnapshot,
  overrides?: Partial<{ balance: number; minedAmount: number }>
) {
  const email = String(user.email || "").trim().toLowerCase();
  const key = accountKey(user);
  const balance = overrides?.balance !== undefined ? num(overrides.balance) : num(user.balance);
  const mined =
    overrides?.minedAmount !== undefined ? num(overrides.minedAmount) : num(user.minedAmount);

  const next: AccountSnapshot = {
    ...user,
    email: email || user.email,
    balance: balance.toFixed(8),
    minedAmount: mined.toFixed(8),
  };

  if (key) {
    writeBalance(key, balance);
    writeMining(key, mined);
  }
  writeJson("currentUser", next);

  try {
    const list = JSON.parse(localStorage.getItem("schoolUsers") || "[]");
    if (Array.isArray(list) && email) {
      const idx = list.findIndex((u: any) => String(u.email || "").toLowerCase() === email);
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...next, password: list[idx].password };
        localStorage.setItem("schoolUsers", JSON.stringify(list));
      }
    }
  } catch {
    /* ignore */
  }

  // Critical: server is source of truth for other browsers
  void syncAccountToServerAsync(next);
  return next;
}

/** Local-only hydrate (no server) */
export function hydrateAccount(user: AccountSnapshot) {
  const key = accountKey(user);
  let wallet = num(user.balance);
  let mining = num(user.minedAmount);
  if (key) {
    const b = readBalance(key);
    const m = readMining(key);
    if (b !== null) wallet = b;
    if (m !== null) mining = m;
  }
  const hydrated = {
    ...user,
    balance: wallet.toFixed(8),
    minedAmount: mining.toFixed(8),
  };
  return { user: hydrated, wallet, mining };
}

/**
 * Server-first hydrate. Other browsers get the same balances.
 * Local cache is updated FROM server when server has data.
 */
export async function hydrateAccountFromServer(user: AccountSnapshot) {
  flushPendingAccountSync();
  const email = String(user.email || "").trim().toLowerCase();
  if (!email) return hydrateAccount(user);

  const remote = await pullAccountFromServer(email);
  if (remote) {
    const wallet = num(remote.balance, 0);
    const mining = num(remote.minedAmount, 0);
    const key = accountKey(remote) || accountKey(user);
    if (key) {
      writeBalance(key, wallet);
      writeMining(key, mining);
    }
    // Merge: remote balances win; keep local-only UI fields if missing remotely
    const hydrated = {
      ...user,
      ...remote,
      email: user.email || remote.email,
      balance: wallet.toFixed(8),
      minedAmount: mining.toFixed(8),
      history: Array.isArray(remote.history) && remote.history.length ? remote.history : user.history,
    };
    writeJson("currentUser", hydrated);
    return { user: hydrated, wallet, mining };
  }

  // No server row yet — push current local state up so it becomes the shared source
  const local = hydrateAccount(user);
  void syncAccountToServerAsync(local.user);
  return local;
}
