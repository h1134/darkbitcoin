import { promises as fs } from "fs";
import path from "path";
import { desc, eq } from "drizzle-orm";
import { getDb, getPool, hasDatabase } from "@/db";
export { getPool, hasDatabase };
import { activityLogs, platformMembers } from "@/db/schema";

export type ActivityItem = {
  id: string;
  email: string;
  action: string;
  details: string;
  name?: string;
  ip?: string;
  userAgent?: string;
  time: string;
  ts: number;
};

export type StoredUser = {
  email: string;
  name: string;
  plan?: string;
  role?: string;
  registeredAt: string;
  lastLoginAt?: string;
  loginCount: number;
  source?: string;
};

type StoreShape = {
  users: Record<string, StoredUser>;
  activity: ActivityItem[];
  memberStates?: Record<string, any>;
  paymentPending?: any[];
  smsInbound?: any[];
  authAccounts?: Record<string, any>;
};

const MAX_ACTIVITY = 500;
let tablesReady = false;

/**
 * Liara persistent disk:
 * - Attach a Disk in Liara console and mount it at `/data` (recommended)
 * - Or set env DATA_DIR / LIARA_DISK_PATH to the mount path
 * Order: explicit env → /data → project data/ → /tmp (last resort, not durable)
 */
function storePaths() {
  const paths: string[] = [];
  const envDir = (process.env.DATA_DIR || process.env.LIARA_DISK_PATH || "").trim();
  if (envDir) {
    paths.push(path.join(envDir, "darkbitcoin-platform-store.json"));
  }
  // Absolute Liara disk common mounts
  paths.push("/data/darkbitcoin-platform-store.json");
  try {
    const root = process.cwd();
    paths.push(path.join(root, "data", "darkbitcoin-platform-store.json"));
    paths.push(path.join(root, "data", "platform-store.json"));
  } catch {
    /* ignore */
  }
  // unique
  return Array.from(new Set(paths.filter(Boolean)));
}

export function getDurableDataDir(): string {
  const envDir = (process.env.DATA_DIR || process.env.LIARA_DISK_PATH || "").trim();
  if (envDir) return envDir;
  return "/data";
}

async function ensureDir(filePath: string) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

export async function readFileStore(): Promise<StoreShape> {
  for (const file of storePaths()) {
    try {
      const raw = await fs.readFile(file, "utf8");
      const data = JSON.parse(raw);
      return {
        users: data.users && typeof data.users === "object" ? data.users : {},
        activity: Array.isArray(data.activity) ? data.activity : [],
        memberStates:
          data.memberStates && typeof data.memberStates === "object" ? data.memberStates : {},
        paymentPending: Array.isArray(data.paymentPending) ? data.paymentPending : [],
        smsInbound: Array.isArray(data.smsInbound) ? data.smsInbound : [],
      };
    } catch {
      /* next */
    }
  }
  return { users: {}, activity: [], memberStates: {}, paymentPending: [], smsInbound: [] };
}

export async function writeFileStore(data: StoreShape) {
  const payload = JSON.stringify(data, null, 2);
  let written = false;
  let lastErr: unknown = null;
  for (const file of storePaths()) {
    try {
      await ensureDir(file);
      await fs.writeFile(file, payload, "utf8");
      written = true;
    } catch (e) {
      lastErr = e;
      console.error("[store] write failed", file, e);
    }
  }
  if (!written && lastErr) console.error("[store] file write failed all paths", lastErr);
  return written;
}

export async function ensurePostgresTables() {
  if (tablesReady || !hasDatabase()) return;
  const pool = getPool();
  if (!pool) return;
  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS "pgcrypto";
    CREATE TABLE IF NOT EXISTS activity_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT,
      ip_address TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_members (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL DEFAULT '',
      plan TEXT DEFAULT 'Standard (Free)',
      role TEXT DEFAULT 'Member',
      login_count INTEGER NOT NULL DEFAULT 0,
      registered_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
      last_login_at TIMESTAMPTZ,
      source TEXT DEFAULT 'web',
      created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
    );
    CREATE INDEX IF NOT EXISTS activity_logs_created_at_idx ON activity_logs (created_at DESC);
    CREATE INDEX IF NOT EXISTS platform_members_last_login_idx ON platform_members (last_login_at DESC NULLS LAST);
    CREATE TABLE IF NOT EXISTS member_account_state (
      email TEXT PRIMARY KEY,
      state JSONB NOT NULL DEFAULT '{}'::jsonb,
      balance NUMERIC(24, 8) DEFAULT 0,
      mined NUMERIC(24, 8) DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_accounts (
      email TEXT PRIMARY KEY,
      password TEXT NOT NULL,
      full_name TEXT NOT NULL DEFAULT '',
      security_code TEXT DEFAULT '',
      plan TEXT DEFAULT 'Standard (Free)',
      role TEXT DEFAULT 'Member',
      profile JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_accounts_updated_idx ON auth_accounts (updated_at DESC);
    CREATE TABLE IF NOT EXISTS platform_complaints (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      full_name TEXT DEFAULT '',
      member_no TEXT,
      subject TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT DEFAULT 'OPEN',
      admin_reply TEXT,
      replied_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_messages (
      id TEXT PRIMARY KEY,
      to_email TEXT NOT NULL,
      to_member_no TEXT,
      to_name TEXT,
      sender TEXT,
      subject TEXT,
      body TEXT NOT NULL,
      is_read BOOLEAN DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
    );
    CREATE INDEX IF NOT EXISTS platform_messages_to_email_idx ON platform_messages (to_email);
  `);
  tablesReady = true;
}

export async function addActivity(input: {
  email: string;
  action: string;
  details?: string;
  name?: string;
  ip?: string;
  userAgent?: string;
}) {
  const email = String(input.email || "").trim().toLowerCase();
  const action = String(input.action || "EVENT").toUpperCase();
  const details = String(input.details || "");
  const name = String(input.name || "");
  const ip = String(input.ip || "");
  const now = Date.now();
  const iso = new Date(now).toISOString();

  const item: ActivityItem = {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    email: email || "unknown",
    action,
    details: name ? `${details}${details ? " · " : ""}${name}` : details,
    name,
    ip,
    userAgent: input.userAgent || "",
    time: iso,
    ts: now,
  };

  // PostgreSQL path
  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const db = getDb();
      if (db) {
        await db.insert(activityLogs).values({
          email: item.email,
          action: item.action,
          details: item.details,
          ipAddress: item.ip || null,
        });

        if (email) {
          const isLogin = action.includes("LOGIN");
          const isRegister = action.includes("REGISTER");
          const existing = await db
            .select()
            .from(platformMembers)
            .where(eq(platformMembers.email, email))
            .limit(1);

          if (existing[0]) {
            await db
              .update(platformMembers)
              .set({
                fullName: name || existing[0].fullName,
                lastLoginAt: isLogin || isRegister ? new Date() : existing[0].lastLoginAt,
                loginCount: isLogin ? (existing[0].loginCount || 0) + 1 : existing[0].loginCount,
              })
              .where(eq(platformMembers.email, email));
          } else {
            await db.insert(platformMembers).values({
              email,
              fullName: name || email,
              plan: "Standard (Free)",
              role: "Member",
              loginCount: isLogin ? 1 : 0,
              registeredAt: new Date(),
              lastLoginAt: isLogin || isRegister ? new Date() : null,
              source: "web",
            });
          }
        }
        return item;
      }
    } catch (e) {
      console.error("[store] postgres addActivity failed, falling back to file", e);
    }
  }

  // File fallback
  const store = await readFileStore();
  store.activity = [item, ...store.activity].slice(0, MAX_ACTIVITY);
  if (email) {
    const existing = store.users[email];
    const isLogin = action.includes("LOGIN");
    const isRegister = action.includes("REGISTER");
    store.users[email] = {
      email,
      name: name || existing?.name || email,
      plan: existing?.plan || "Standard (Free)",
      role: existing?.role || "Member",
      registeredAt: existing?.registeredAt || iso,
      lastLoginAt: isLogin || isRegister ? iso : existing?.lastLoginAt,
      loginCount: (existing?.loginCount || 0) + (isLogin ? 1 : 0),
      source: existing?.source || "web",
    };
  }
  await writeFileStore(store);
  return item;
}

export async function upsertUser(user: {
  email: string;
  name?: string;
  plan?: string;
  role?: string;
  source?: string;
}) {
  const email = String(user.email || "").trim().toLowerCase();
  if (!email) return null;

  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const db = getDb();
      if (db) {
        const existing = await db
          .select()
          .from(platformMembers)
          .where(eq(platformMembers.email, email))
          .limit(1);
        if (existing[0]) {
          await db
            .update(platformMembers)
            .set({
              fullName: user.name || existing[0].fullName,
              plan: user.plan || existing[0].plan,
              role: user.role || existing[0].role,
            })
            .where(eq(platformMembers.email, email));
        } else {
          await db.insert(platformMembers).values({
            email,
            fullName: user.name || email,
            plan: user.plan || "Standard (Free)",
            role: user.role || "Member",
            loginCount: 0,
            source: user.source || "web",
          });
        }
        return {
          email,
          name: user.name || email,
          plan: user.plan || "Standard (Free)",
          role: user.role || "Member",
          registeredAt: new Date().toISOString(),
          loginCount: 0,
          source: user.source || "web",
        } as StoredUser;
      }
    } catch (e) {
      console.error("[store] postgres upsertUser failed", e);
    }
  }

  const store = await readFileStore();
  const existing = store.users[email];
  const now = new Date().toISOString();
  store.users[email] = {
    email,
    name: user.name || existing?.name || email,
    plan: user.plan || existing?.plan || "Standard (Free)",
    role: user.role || existing?.role || "Member",
    registeredAt: existing?.registeredAt || now,
    lastLoginAt: existing?.lastLoginAt,
    loginCount: existing?.loginCount || 0,
    source: user.source || existing?.source || "web",
  };
  await writeFileStore(store);
  return store.users[email];
}

export async function getAdminSnapshot() {
  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const db = getDb();
      if (db) {
        const memberRows = await db
          .select()
          .from(platformMembers)
          .orderBy(desc(platformMembers.registeredAt));
        const activityRows = await db
          .select()
          .from(activityLogs)
          .orderBy(desc(activityLogs.createdAt))
          .limit(300);

        const users: StoredUser[] = memberRows.map((m) => ({
          email: m.email,
          name: m.fullName || m.email,
          plan: m.plan || "Standard (Free)",
          role: m.role || "Member",
          registeredAt: m.registeredAt ? new Date(m.registeredAt).toISOString() : "",
          lastLoginAt: m.lastLoginAt ? new Date(m.lastLoginAt).toISOString() : undefined,
          loginCount: m.loginCount || 0,
          source: m.source || "web",
        }));

        const activity: ActivityItem[] = activityRows.map((a) => {
          const ts = a.createdAt ? new Date(a.createdAt).getTime() : Date.now();
          return {
            id: String(a.id),
            email: a.email,
            action: a.action,
            details: a.details || "",
            ip: a.ipAddress || "",
            time: a.createdAt ? new Date(a.createdAt).toISOString() : new Date(ts).toISOString(),
            ts,
          };
        });

        return {
          users,
          activity,
          totals: {
            users: users.length,
            logins: activity.filter((a) => a.action.includes("LOGIN")).length,
            registers: activity.filter((a) => a.action.includes("REGISTER")).length,
            events: activity.length,
          },
          storage: "postgresql" as const,
        };
      }
    } catch (e) {
      console.error("[store] postgres snapshot failed, file fallback", e);
    }
  }

  const store = await readFileStore();
  const users = Object.values(store.users).sort((a, b) => {
    const ta = Date.parse(a.lastLoginAt || a.registeredAt || "0");
    const tb = Date.parse(b.lastLoginAt || b.registeredAt || "0");
    return tb - ta;
  });
  return {
    users,
    activity: store.activity,
    totals: {
      users: users.length,
      logins: store.activity.filter((a) => a.action.includes("LOGIN")).length,
      registers: store.activity.filter((a) => a.action.includes("REGISTER")).length,
      events: store.activity.length,
    },
    storage: "file" as const,
  };
}


export type ComplaintItem = {
  id: string;
  email: string;
  name?: string;
  memberNo?: string;
  subject: string;
  content: string;
  status: string;
  adminReply?: string;
  repliedAt?: string;
  createdAt: string;
  ts: number;
};

export type AdminMessageItem = {
  id: string;
  toEmail: string;
  toMemberNo?: string;
  toName?: string;
  from: string;
  subject: string;
  body: string;
  read: boolean;
  createdAt: string;
  ts: number;
};

function memberNoFromEmail(email: string) {
  const e = email.trim().toLowerCase();
  let h = 0;
  for (let i = 0; i < e.length; i++) h = (h * 31 + e.charCodeAt(i)) >>> 0;
  const num = (h % 900000) + 100000;
  return `MBR-${num}`;
}

export async function addComplaint(input: {
  email: string;
  name?: string;
  subject: string;
  content: string;
}) {
  const email = String(input.email || "").trim().toLowerCase();
  const now = Date.now();
  const item: ComplaintItem = {
    id: `TKT-${now.toString(36).toUpperCase()}`,
    email,
    name: input.name || "",
    memberNo: memberNoFromEmail(email || "unknown"),
    subject: String(input.subject || "").trim(),
    content: String(input.content || "").trim(),
    status: "OPEN",
    createdAt: new Date(now).toISOString(),
    ts: now,
  };

  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        await pool.query(
          `INSERT INTO platform_complaints (id, email, full_name, member_no, subject, content, status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
           ON CONFLICT (id) DO NOTHING`,
          [item.id, item.email, item.name, item.memberNo, item.subject, item.content, item.status]
        );
        return item;
      }
    } catch (e) {
      console.error("[store] complaint db fail", e);
    }
  }

  const store = await readFileStore();
  const complaints = Array.isArray((store as any).complaints) ? (store as any).complaints : [];
  (store as any).complaints = [item, ...complaints].slice(0, 500);
  await writeFileStore(store);
  return item;
}

export async function replyComplaint(id: string, reply: string) {
  const text = String(reply || "").trim();
  if (!id || !text) throw new Error("id and reply required");
  const now = new Date().toISOString();

  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        await pool.query(
          `UPDATE platform_complaints SET admin_reply=$1, status='REPLIED', replied_at=NOW() WHERE id=$2`,
          [text, id]
        );
        const r = await pool.query(`SELECT email, full_name, member_no, subject FROM platform_complaints WHERE id=$1`, [id]);
        const row = r.rows[0];
        if (row) {
          await addAdminMessage({
            toEmail: row.email,
            toMemberNo: row.member_no,
            toName: row.full_name,
            subject: `Reply to ticket ${id}`,
            body: text,
          });
        }
        return { id, reply: text, status: "REPLIED", repliedAt: now };
      }
    } catch (e) {
      console.error("[store] reply db fail", e);
    }
  }

  const store = await readFileStore();
  const complaints: ComplaintItem[] = Array.isArray((store as any).complaints) ? (store as any).complaints : [];
  let target: ComplaintItem | null = null;
  (store as any).complaints = complaints.map((c) => {
    if (c.id === id) {
      target = { ...c, adminReply: text, status: "REPLIED", repliedAt: now };
      return target;
    }
    return c;
  });
  await writeFileStore(store);
  if (target) {
    await addAdminMessage({
      toEmail: (target as ComplaintItem).email,
      toMemberNo: (target as ComplaintItem).memberNo,
      toName: (target as ComplaintItem).name,
      subject: `Reply to ticket ${id}`,
      body: text,
    });
  }
  return { id, reply: text, status: "REPLIED", repliedAt: now };
}

export async function addAdminMessage(input: {
  toEmail: string;
  toMemberNo?: string;
  toName?: string;
  subject: string;
  body: string;
}) {
  const toEmail = String(input.toEmail || "").trim().toLowerCase();
  const now = Date.now();
  const item: AdminMessageItem = {
    id: `MSG-${now.toString(36).toUpperCase()}`,
    toEmail,
    toMemberNo: input.toMemberNo || memberNoFromEmail(toEmail),
    toName: input.toName || "",
    from: "Admin Desk · Dark Bitcoin",
    subject: String(input.subject || "Message from Admin").trim(),
    body: String(input.body || "").trim(),
    read: false,
    createdAt: new Date(now).toISOString(),
    ts: now,
  };

  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        await pool.query(
          `INSERT INTO platform_messages (id, to_email, to_member_no, to_name, sender, subject, body, is_read, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,false,NOW())`,
          [item.id, item.toEmail, item.toMemberNo, item.toName, item.from, item.subject, item.body]
        );
        return item;
      }
    } catch (e) {
      console.error("[store] message db fail", e);
    }
  }

  const store = await readFileStore();
  const messages = Array.isArray((store as any).messages) ? (store as any).messages : [];
  (store as any).messages = [item, ...messages].slice(0, 1000);
  await writeFileStore(store);
  return item;
}

export async function findMemberByNoOrEmail(query: string) {
  const raw = String(query || "").trim();
  const q = raw.toLowerCase();
  if (!q) return null;
  const normalizeNo = (v: string) => v.toLowerCase().replace(/^mbr-/, "").replace(/\s+/g, "");
  const qNo = normalizeNo(q);

  const snap = await getAdminSnapshot();
  const users = snap.users || [];
  for (const u of users) {
    const no = memberNoFromEmail(u.email);
    if (
      u.email.toLowerCase() === q ||
      normalizeNo(no) === qNo ||
      no.toLowerCase() === q
    ) {
      return { ...u, memberNo: no };
    }
  }

  // Static school ledger members (always messageable by number)
  try {
    const { schoolUsers } = await import("@/lib/school-users");
    for (const u of schoolUsers || []) {
      const email = String(u.email || "").toLowerCase();
      if (!email) continue;
      const no = memberNoFromEmail(email);
      if (email === q || normalizeNo(no) === qNo || no.toLowerCase() === q) {
        return {
          email,
          name: u.name || email,
          plan: u.role || "School ledger",
          loginCount: 0,
          registeredAt: "",
          memberNo: no,
        };
      }
    }
  } catch { /* ignore */ }

  // Phone number target
  const asPhone = await findMemberByPhone(raw);
  if (asPhone) return asPhone;

  // Raw email always accepted (message is stored for that inbox)
  if (q.includes("@")) {
    return {
      email: q,
      name: q,
      memberNo: memberNoFromEmail(q),
      loginCount: 0,
      registeredAt: "",
    };
  }

  // Accept pure member number form even if not yet seen — store under synthetic inbox key
  // so the message is kept until a matching member appears (same hash email unknown).
  // Without email we cannot deliver to a browser session; require email OR known MBR.
  return null;
}


export function normalizePhone(phone: string) {
  let p = String(phone || "").trim();
  // convert leading 00 to +
  if (p.startsWith("00")) p = "+" + p.slice(2);
  p = p.replace(/[^\d+]/g, "");
  // keep single leading +
  if (p.indexOf("+") > 0) p = p.replace(/\+/g, "");
  if (p.startsWith("++")) p = "+" + p.replace(/\+/g, "");
  return p.trim();
}

/** Best-effort E.164 for global SMS. If no +, assume as-is digits (caller should include country code). */
export function toE164(phone: string): string | null {
  let p = normalizePhone(phone);
  if (!p) return null;
  if (p.startsWith("+")) {
    const digits = p.slice(1).replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 15) return null;
    return "+" + digits;
  }
  const digits = p.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  // Already includes country code without +  (e.g. 98912... or 7916...)
  return "+" + digits;
}

export async function findMemberByPhone(phone: string) {
  const target = normalizePhone(phone);
  if (!target || target.length < 8) return null;
  const snap = await getAdminSnapshot();
  for (const u of snap.users || []) {
    const p = normalizePhone((u as any).phone || "");
    if (p && (p === target || p.endsWith(target.slice(-10)) || target.endsWith(p.slice(-10)))) {
      return { ...u, memberNo: memberNoFromEmail(u.email), phone: p };
    }
  }
  try {
    const { schoolUsers } = await import("@/lib/school-users");
    for (const u of schoolUsers || []) {
      const p = normalizePhone((u as any).phone || "");
      const email = String(u.email || "").toLowerCase();
      if (!p || !email) continue;
      if (p === target || p.endsWith(target.slice(-10)) || target.endsWith(p.slice(-10))) {
        return {
          email,
          name: u.name || email,
          phone: p,
          memberNo: memberNoFromEmail(email),
          plan: u.role,
          loginCount: 0,
          registeredAt: "",
        };
      }
    }
  } catch { /* ignore */ }
  return null;
}

/** Optional real SMS via provider env — sender name always Dark Bitcoin */
export async function sendSmsToPhone(phone: string, text: string) {
  const fromName = process.env.SMS_SENDER_NAME || "Dark Bitcoin";
  const raw = String(phone || "").trim();
  const body = String(text || "").trim();
  if (!body) return { ok: false, error: "Empty message", fromName };

  // Digits only helper
  let digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("00")) digits = "+" + digits.slice(2);
  // Keep + for E.164 style preferred by Ghasedak international OTP
  let e164 = "";
  if (digits.startsWith("+")) {
    e164 = "+" + digits.slice(1).replace(/\D/g, "");
  } else {
    const d = digits.replace(/\D/g, "");
    if (d.startsWith("09") && d.length === 11) e164 = "+98" + d.slice(1);
    else if (d.startsWith("98") && d.length >= 12) e164 = "+" + d;
    else if (d.length >= 10) e164 = "+" + d;
    else return { ok: false, error: "Invalid number. Example US: +12169780881 | Iran: 0912…", fromName };
  }
  if (e164.length < 10 || e164.length > 16) {
    return { ok: false, error: "Invalid number length. Use full country code e.g. +12169780881", fromName };
  }

  const isIran = e164.startsWith("+98");
  // Iran domestic line format 09…
  const receptorIran = isIran ? "0" + e164.slice(3) : "";
  // International OTP: Ghasedak wants +countrycode+number (English digits only)
  const receptorIntlPlus = e164; // +12169780881
  const receptorIntl00 = "00" + e164.slice(1); // 0012169780881

  const smsBody = body.startsWith("Dark Bitcoin") ? body : `Dark Bitcoin: ${body}`;
  const codeMatch = body.match(/\b(\d{4,8})\b/);
  const token = codeMatch ? codeMatch[1] : String(Math.floor(100000 + Math.random() * 900000));
  const errors: string[] = [];

  const ghasedakKey =
    process.env.GHASEDAK_API_KEY ||
    (process.env.SMS_PROVIDER === "ghasedak" ? process.env.SMS_API_KEY : "") ||
    "";
  const ghasedakLine = process.env.GHASEDAK_LINE || process.env.SMS_FROM_NUMBER || "";
  const otpTemplate = process.env.GHASEDAK_OTP_TEMPLATE || process.env.GHASEDAK_TEMPLATE || "DarkBitcoinVerify";

  if (ghasedakKey) {
    try {
      if (isIran) {
        const res = await fetch("https://gateway.ghasedak.me/rest/api/v1/webservice/sendsinglesms", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ApiKey: ghasedakKey,
            Accept: "application/json",
          },
          body: JSON.stringify({
            message: smsBody,
            receptor: receptorIran,
            lineNumber: ghasedakLine || undefined,
            clientReferenceId: `db-ir-${Date.now()}`,
          }),
        });
        const data = await res.json().catch(() => ({} as any));
        if (res.ok && (data.isSuccess === true || data.statusCode === 200)) {
          return { ok: true, provider: "ghasedak-iran", to: e164, fromName };
        }
        const res2 = await fetch("https://api.ghasedak.me/v2/sms/send/simple", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            apikey: ghasedakKey,
            Accept: "application/json",
          },
          body: new URLSearchParams({
            message: smsBody,
            receptor: receptorIran,
            linenumber: ghasedakLine || "",
          }).toString(),
        });
        const data2 = await res2.json().catch(() => ({} as any));
        if (res2.ok && (data2.result === "success" || data2?.messageids)) {
          return { ok: true, provider: "ghasedak-iran-v2", to: e164, fromName };
        }
        errors.push(`ghasedak-iran: ${data?.message || data2?.message || res.status}`);
      } else {
        // International: ONLY SendOtpSMS — mobile must be +countrycode+number
        const mobiles = [receptorIntlPlus, receptorIntl00];
        const url = "https://gateway.ghasedak.me/rest/api/v1/WebService/SendOtpSMS";
        for (const mobile of mobiles) {
          const payloads = [
            {
              receptors: [{ mobile, clientReferenceId: `db-otp-${Date.now()}` }],
              templateName: otpTemplate,
              inputs: [{ param: "Code", value: token }],
            },
            {
              receptors: [{ mobile, clientReferenceId: `db-otp2-${Date.now()}` }],
              templateName: otpTemplate,
              inputs: [{ param: "Code", value: token }, { param: "Name", value: fromName }],
            },
          ];
          for (const payload of payloads) {
            try {
              const res = await fetch(url, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  ApiKey: ghasedakKey,
                  Accept: "application/json",
                },
                body: JSON.stringify(payload),
              });
              const data = await res.json().catch(() => ({} as any));
              if (res.ok && (data.isSuccess === true || data.statusCode === 200 || data.statuscode === 200)) {
                return {
                  ok: true,
                  provider: "ghasedak-intl-otp",
                  to: mobile,
                  fromName,
                  note: `template=${otpTemplate}`,
                };
              }
              errors.push(`otp ${mobile}: ${data?.message || data?.statusCode || res.status}`);
            } catch (e: any) {
              errors.push(`otp: ${String(e?.message || e)}`);
            }
          }
        }
        errors.push(
          "Intl needs approved OTP template (e.g. DarkBitcoin) with %Code%. Number like +12169780881. Iran line cannot send intl simple SMS."
        );
      }
    } catch (e: any) {
      errors.push(`ghasedak: ${String(e?.message || e)}`);
    }
  }

  if (!ghasedakKey) {
    return { ok: false, queued: true, to: e164, fromName, error: "GHASEDAK_API_KEY missing" };
  }
  return { ok: false, to: e164, fromName, error: errors.join(" | ") || "SMS failed" };
}

export async function addPhoneMessage(input: {
  phone: string;
  subject?: string;
  body: string;
  toEmail?: string;
  toName?: string;
  toMemberNo?: string;
}) {
  const phone = normalizePhone(input.phone);
  const body = String(input.body || "").trim();
  const subject = String(input.subject || "Dark Bitcoin").trim();
  const now = Date.now();
  const item = {
    id: `SMS-${now.toString(36).toUpperCase()}`,
    phone,
    toEmail: input.toEmail || "",
    toName: input.toName || "",
    toMemberNo: input.toMemberNo || "",
    from: "Dark Bitcoin",
    subject,
    body,
    channel: "phone",
    createdAt: new Date(now).toISOString(),
    ts: now,
  };

  // Persist phone log
  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        await pool.query(
          `INSERT INTO platform_phone_messages (id, phone, to_email, to_name, to_member_no, sender, subject, body, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())`,
          [item.id, item.phone, item.toEmail, item.toName, item.toMemberNo, item.from, item.subject, item.body]
        );
      }
    } catch (e) {
      console.error("[store] phone msg db", e);
    }
  }
  try {
    const store = await readFileStore();
    const list = Array.isArray((store as any).phoneMessages) ? (store as any).phoneMessages : [];
    (store as any).phoneMessages = [item, ...list].slice(0, 1000);
    await writeFileStore(store);
  } catch { /* ignore */ }

  // If linked to a member email, also put in member inbox
  if (input.toEmail) {
    await addAdminMessage({
      toEmail: input.toEmail,
      toMemberNo: input.toMemberNo,
      toName: input.toName,
      subject: `${subject} · SMS`,
      body: `To ${phone}\n\n${body}`,
    });
  }

  const sms = await sendSmsToPhone(phone, body);
  return { item, sms };
}




export async function saveMemberAccountState(input: {
  email: string;
  state: Record<string, any>;
  balance?: number;
  mined?: number;
}) {
  const email = String(input.email || "").trim().toLowerCase();
  if (!email || !email.includes("@")) return { ok: false, error: "email required" };
  const state = input.state || {};
  const balance = Number(input.balance ?? state.balance ?? 0);
  const mined = Number(input.mined ?? state.minedAmount ?? 0);
  const bal = Number.isFinite(balance) ? Number(balance.toFixed(8)) : 0;
  const mine = Number.isFinite(mined) ? Number(mined.toFixed(8)) : 0;
  const payload = {
    ...state,
    email,
    balance: bal.toFixed(8),
    minedAmount: mine.toFixed(8),
    updatedAt: new Date().toISOString(),
  };

  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        await pool.query(
          `INSERT INTO member_account_state (email, state, balance, mined, updated_at)
           VALUES ($1, $2::jsonb, $3, $4, NOW())
           ON CONFLICT (email) DO UPDATE SET
             state = EXCLUDED.state,
             balance = EXCLUDED.balance,
             mined = EXCLUDED.mined,
             updated_at = NOW()`,
          [email, JSON.stringify(payload), bal, mine]
        );
      }
    } catch (e) {
      console.error("[store] saveMemberAccountState db", e);
    }
  }

  try {
    const store = await readFileStore();
    const map = (store as any).memberStates && typeof (store as any).memberStates === "object"
      ? (store as any).memberStates
      : {};
    map[email] = { ...payload, balance: bal, mined: mine };
    (store as any).memberStates = map;
    await writeFileStore(store);
  } catch (e) {
    console.error("[store] saveMemberAccountState file", e);
  }
  return { ok: true, email, balance: bal, mined: mine, state: payload };
}

export async function loadMemberAccountState(emailRaw: string) {
  const email = String(emailRaw || "").trim().toLowerCase();
  if (!email) return null;

  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        const r = await pool.query(
          `SELECT email, state, balance, mined, updated_at FROM member_account_state WHERE email = $1 LIMIT 1`,
          [email]
        );
        if (r.rows?.[0]) {
          const row = r.rows[0];
          const state = typeof row.state === "string" ? JSON.parse(row.state) : row.state || {};
          return {
            email,
            ...state,
            balance: Number(row.balance ?? state.balance ?? 0),
            minedAmount: Number(row.mined ?? state.minedAmount ?? 0),
            updatedAt: row.updated_at,
            source: "database",
          };
        }
      }
    } catch (e) {
      console.error("[store] loadMemberAccountState db", e);
    }
  }

  try {
    const store = await readFileStore();
    const map = (store as any).memberStates || {};
    const row = map[email];
    if (row) {
      return {
        email,
        ...row,
        balance: Number(row.balance ?? 0),
        minedAmount: Number(row.mined ?? row.minedAmount ?? 0),
        source: "file",
      };
    }
  } catch { /* ignore */ }
  return null;
}

export async function listComplaints() {
  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        const r = await pool.query(
          `SELECT id, email, full_name, member_no, subject, content, status, admin_reply, replied_at, created_at
           FROM platform_complaints ORDER BY created_at DESC LIMIT 300`
        );
        return r.rows.map((row: any) => ({
          id: row.id,
          email: row.email,
          name: row.full_name || "",
          memberNo: row.member_no || memberNoFromEmail(row.email),
          subject: row.subject,
          content: row.content,
          status: row.status,
          adminReply: row.admin_reply || "",
          repliedAt: row.replied_at ? new Date(row.replied_at).toISOString() : "",
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : "",
          ts: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
        }));
      }
    } catch (e) {
      console.error("[store] list complaints db", e);
    }
  }
  const store = await readFileStore();
  return Array.isArray((store as any).complaints) ? (store as any).complaints : [];
}

export async function listMessagesForEmail(email: string) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return [];
  if (hasDatabase()) {
    try {
      await ensurePostgresTables();
      const pool = getPool();
      if (pool) {
        const r = await pool.query(
          `SELECT id, to_email, to_member_no, to_name, sender, subject, body, is_read, created_at
           FROM platform_messages WHERE lower(to_email)=$1 ORDER BY created_at DESC LIMIT 100`,
          [e]
        );
        return r.rows.map((row: any) => ({
          id: row.id,
          toEmail: row.to_email,
          toMemberNo: row.to_member_no,
          toName: row.to_name,
          from: row.sender,
          subject: row.subject,
          body: row.body,
          read: Boolean(row.is_read),
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : "",
          ts: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
        }));
      }
    } catch (e2) {
      console.error("[store] list messages db", e2);
    }
  }
  const store = await readFileStore();
  const messages: AdminMessageItem[] = Array.isArray((store as any).messages) ? (store as any).messages : [];
  return messages.filter((m) => m.toEmail === e);
}

export { memberNoFromEmail };

export function getAdminSecret() {
  return process.env.ADMIN_SECRET || process.env.ADMIN_PASSWORD || "RoyalDarkAdmin2026";
}

export function getStorageMode() {
  return hasDatabase() ? "postgresql" : "file";
}


/** Durable registration — Postgres + file store so re-login works on any browser */
export async function registerAuthAccount(input: {
  email: string;
  password: string;
  fullName: string;
  securityCode?: string;
  plan?: string;
}) {
  const email = String(input.email || "").trim().toLowerCase();
  const password = String(input.password || "");
  const fullName = String(input.fullName || "").trim() || "Member";
  const securityCode = String(input.securityCode || "").trim();
  const plan = String(input.plan || "Standard (Free)");
  if (!email.includes("@") || password.length < 4) {
    return { ok: false as const, error: "Invalid email or password" };
  }

  const profile: Record<string, any> = {
    email,
    name: fullName,
    password,
    securityCode,
    plan,
    role: "Member",
    balance: "0",
    minedAmount: "0",
    isVIP: false,
    kycVerified: false,
    history: [],
    phone: "",
    address: "",
    country: "",
    profileImage: "",
    idImage: "",
  };

  // Always persist to durable file store first (works even if DB is down)
  try {
    const store = await readFileStore();
    (store as any).authAccounts = (store as any).authAccounts || {};
    const existingFile = (store as any).authAccounts[email];
    if (existingFile && String(existingFile.password) !== password) {
      return { ok: false as const, error: "Email already registered" };
    }
    (store as any).authAccounts[email] = { ...profile, password };
    store.users = store.users || {};
    store.users[email] = {
      email,
      name: fullName,
      plan,
      role: "Member",
      registeredAt: new Date().toISOString(),
      loginCount: 0,
      source: "register",
    };
    store.memberStates = store.memberStates || {};
    store.memberStates[email] = { ...profile };
    await writeFileStore(store);
  } catch (e) {
    console.error("[registerAuthAccount] file store", e);
    // continue — try DB
  }

  // Postgres (best effort, never throw out of this function)
  try {
    await ensurePostgresTables();
  } catch (e) {
    console.error("[registerAuthAccount] ensure tables", e);
  }

  if (hasDatabase()) {
    const pool = getPool();
    if (pool) {
      try {
        const existing = await pool.query(
          `SELECT email, password FROM auth_accounts WHERE email = $1 LIMIT 1`,
          [email]
        );
        if (existing.rows.length) {
          if (String(existing.rows[0].password) === password) {
            await pool.query(
              `UPDATE auth_accounts SET full_name = $2, security_code = $3, plan = $4, profile = $5::jsonb, updated_at = NOW() WHERE email = $1`,
              [email, fullName, securityCode, plan, JSON.stringify(profile)]
            );
          } else {
            return { ok: false as const, error: "Email already registered" };
          }
        } else {
          await pool.query(
            `INSERT INTO auth_accounts (email, password, full_name, security_code, plan, role, profile, updated_at)
             VALUES ($1,$2,$3,$4,$5,'Member',$6::jsonb, NOW())`,
            [email, password, fullName, securityCode, plan, JSON.stringify(profile)]
          );
        }
      } catch (e) {
        console.error("[registerAuthAccount] auth_accounts", e);
      }
      try {
        await pool.query(
          `INSERT INTO platform_members (email, full_name, plan, role, login_count, registered_at, last_login_at, source)
           VALUES ($1,$2,$3,'Member',0,NOW(),NULL,'register')
           ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name, plan = EXCLUDED.plan`,
          [email, fullName, plan]
        );
      } catch (e) {
        console.error("[registerAuthAccount] platform_members", e);
      }
      try {
        await pool.query(
          `INSERT INTO member_account_state (email, state, balance, mined, updated_at)
           VALUES ($1, $2::jsonb, 0, 0, NOW())
           ON CONFLICT (email) DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()`,
          [email, JSON.stringify(profile)]
        );
      } catch (e) {
        console.error("[registerAuthAccount] member_account_state", e);
      }
    }
  }

  return { ok: true as const, user: { ...profile, password: undefined } };
}

export async function loginAuthAccount(emailRaw: string, passwordRaw: string) {
  const email = String(emailRaw || "").trim().toLowerCase();
  const password = String(passwordRaw || "");
  if (!email || !password) return { ok: false as const, error: "Email and password required" };
  await ensurePostgresTables();

  // 1) Postgres auth_accounts
  if (hasDatabase()) {
    const pool = getPool();
    if (pool) {
      try {
        const r = await pool.query(
          `SELECT email, password, full_name, security_code, plan, role, profile FROM auth_accounts WHERE email = $1 LIMIT 1`,
          [email]
        );
        if (r.rows.length) {
          const row = r.rows[0];
          if (String(row.password) !== password) {
            return { ok: false as const, error: "Invalid email or password" };
          }
          await pool.query(
            `UPDATE platform_members SET login_count = COALESCE(login_count,0) + 1, last_login_at = NOW() WHERE email = $1`,
            [email]
          );
          const profile =
            typeof row.profile === "object" && row.profile
              ? row.profile
              : {
                  email,
                  name: row.full_name,
                  plan: row.plan,
                  securityCode: row.security_code,
                };
          // Merge live balances from member_account_state
          try {
            const st = await pool.query(
              `SELECT balance, mined, state FROM member_account_state WHERE email = $1 LIMIT 1`,
              [email]
            );
            if (st.rows.length) {
              const s = st.rows[0];
              const stateObj = typeof s.state === "object" ? s.state : {};
              Object.assign(profile, stateObj, {
                balance: s.balance != null ? String(s.balance) : profile.balance,
                minedAmount: s.mined != null ? String(s.mined) : profile.minedAmount,
              });
            }
          } catch { /* ignore */ }
          return {
            ok: true as const,
            user: {
              ...profile,
              email,
              name: profile.name || row.full_name,
              password: undefined,
              plan: profile.plan || row.plan || "Standard (Free)",
              securityCode: profile.securityCode || row.security_code || "",
            },
          };
        }
      } catch (e) {
        console.error("[loginAuthAccount] pg", e);
      }
    }
  }

  // 2) File store authAccounts
  try {
    const store = await readFileStore();
    const acc = (store as any).authAccounts?.[email];
    if (acc) {
      if (String(acc.password) !== password) {
        return { ok: false as const, error: "Invalid email or password" };
      }
      const state = store.memberStates?.[email] || {};
      return {
        ok: true as const,
        user: {
          ...acc,
          ...state,
          email,
          password: undefined,
          name: state.name || acc.name || acc.fullName,
        },
      };
    }
  } catch { /* ignore */ }

  // 3) member_account_state profile may hold password for older registrations
  if (hasDatabase()) {
    const pool = getPool();
    if (pool) {
      try {
        const st = await pool.query(
          `SELECT balance, mined, state FROM member_account_state WHERE email = $1 LIMIT 1`,
          [email]
        );
        if (st.rows.length) {
          const state = typeof st.rows[0].state === "object" && st.rows[0].state ? st.rows[0].state : {};
          const pwd = String(state.password || state.pass || "");
          if (pwd && pwd === password) {
            // Promote into auth_accounts for next login
            try {
              await pool.query(
                `INSERT INTO auth_accounts (email, password, full_name, security_code, plan, role, profile, updated_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb, NOW())
                 ON CONFLICT (email) DO UPDATE SET password = EXCLUDED.password, updated_at = NOW()`,
                [
                  email,
                  password,
                  String(state.name || state.fullName || email),
                  String(state.securityCode || ""),
                  String(state.plan || "Standard (Free)"),
                  String(state.role || "Member"),
                  JSON.stringify({ ...state, email, password }),
                ]
              );
            } catch { /* ignore promote errors */ }
            return {
              ok: true as const,
              user: {
                ...state,
                email,
                password: undefined,
                balance: st.rows[0].balance != null ? String(st.rows[0].balance) : state.balance,
                minedAmount: st.rows[0].mined != null ? String(st.rows[0].mined) : state.minedAmount,
              },
            };
          }
        }
      } catch (e) {
        console.error("[loginAuthAccount] state fallback", e);
      }
    }
  }

  return { ok: false as const, error: "Account not found. Please register first." };
}

/** List registered emails for admin recovery */
export async function listAuthEmails(): Promise<string[]> {
  const emails = new Set<string>();
  try {
    const store = await readFileStore();
    Object.keys((store as any).authAccounts || {}).forEach((e) => emails.add(e));
    Object.keys(store.memberStates || {}).forEach((e) => emails.add(e));
    Object.keys(store.users || {}).forEach((e) => emails.add(e));
  } catch { /* ignore */ }
  if (hasDatabase()) {
    const pool = getPool();
    if (pool) {
      try {
        await ensurePostgresTables();
        const r = await pool.query(`SELECT email FROM auth_accounts`);
        r.rows.forEach((row: any) => emails.add(String(row.email).toLowerCase()));
        const r2 = await pool.query(`SELECT email FROM platform_members`);
        r2.rows.forEach((row: any) => emails.add(String(row.email).toLowerCase()));
      } catch { /* ignore */ }
    }
  }
  return Array.from(emails).filter(Boolean).sort();
}

/** Server-side internal transfer between two member emails */
export async function serverInternalTransfer(fromEmail: string, toEmail: string, amount: number) {
  const from = String(fromEmail || "").trim().toLowerCase();
  const to = String(toEmail || "").trim().toLowerCase();
  const qty = Number(amount);
  if (!from.includes("@") || !to.includes("@") || !(qty > 0)) {
    return { ok: false as const, error: "Invalid transfer parameters" };
  }
  if (from === to) return { ok: false as const, error: "Cannot transfer to yourself" };
  await ensurePostgresTables();

  const loadBal = async (email: string) => {
    if (hasDatabase()) {
      const pool = getPool();
      if (pool) {
        const r = await pool.query(
          `SELECT balance, mined, state FROM member_account_state WHERE email = $1 LIMIT 1`,
          [email]
        );
        if (r.rows.length) {
          return {
            balance: Number(r.rows[0].balance || 0),
            mined: Number(r.rows[0].mined || 0),
            state: typeof r.rows[0].state === "object" ? r.rows[0].state : {},
          };
        }
      }
    }
    const store = await readFileStore();
    const st = store.memberStates?.[email] || {};
    return {
      balance: Number(st.balance || 0),
      mined: Number(st.minedAmount || st.mined || 0),
      state: st,
    };
  };

  const saveBal = async (email: string, balance: number, mined: number, state: any) => {
    const nextState = { ...state, email, balance: String(balance), minedAmount: String(mined) };
    if (hasDatabase()) {
      const pool = getPool();
      if (pool) {
        await pool.query(
          `INSERT INTO member_account_state (email, state, balance, mined, updated_at)
           VALUES ($1, $2::jsonb, $3, $4, NOW())
           ON CONFLICT (email) DO UPDATE SET state = EXCLUDED.state, balance = EXCLUDED.balance, mined = EXCLUDED.mined, updated_at = NOW()`,
          [email, JSON.stringify(nextState), balance, mined]
        );
      }
    }
    const store = await readFileStore();
    store.memberStates = store.memberStates || {};
    store.memberStates[email] = nextState;
    await writeFileStore(store);
  };

  const sender = await loadBal(from);
  if (qty > sender.balance + 1e-12) {
    return { ok: false as const, error: "Insufficient balance" };
  }
  const recipient = await loadBal(to);
  // Recipient must exist as registered or ledger
  let recipientExists = false;
  if (hasDatabase()) {
    const pool = getPool();
    if (pool) {
      const a = await pool.query(`SELECT 1 FROM auth_accounts WHERE email = $1 LIMIT 1`, [to]);
      const b = await pool.query(`SELECT 1 FROM platform_members WHERE email = $1 LIMIT 1`, [to]);
      const c = await pool.query(`SELECT 1 FROM member_account_state WHERE email = $1 LIMIT 1`, [to]);
      recipientExists = a.rows.length + b.rows.length + c.rows.length > 0;
    }
  }
  if (!recipientExists) {
    const store = await readFileStore();
    recipientExists = Boolean(
      (store as any).authAccounts?.[to] || store.users?.[to] || store.memberStates?.[to]
    );
  }
  if (!recipientExists) {
    // still allow transfer to known school ledger emails
    try {
      const { schoolUsers } = await import("@/lib/school-users");
      recipientExists = (schoolUsers || []).some(
        (u: any) => String(u.email || "").toLowerCase() === to
      );
    } catch { /* ignore */ }
  }
  if (!recipientExists) {
    return { ok: false as const, error: "Recipient not found on platform" };
  }

  const nextFrom = Number((sender.balance - qty).toFixed(8));
  const nextTo = Number((recipient.balance + qty).toFixed(8));
  await saveBal(from, nextFrom, sender.mined, sender.state);
  await saveBal(to, nextTo, recipient.mined, recipient.state);
  return {
    ok: true as const,
    fromBalance: nextFrom,
    toBalance: nextTo,
  };
}

