import { pgTable, text, timestamp, uuid, numeric, boolean, integer } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  password: text("password"),
  fullName: text("full_name").default("Guest User").notNull(),
  profileImage: text("profile_image"),
  idDocumentImage: text("id_document_image"), // KYC ID Image
  residentialAddress: text("residential_address"),
  phoneNumber: text("phone_number"),
  country: text("country"),
  securityCode: text("security_code").default("12345678").notNull(),
  emailVerified: boolean("email_verified").default(false),
  verificationCode: text("verification_code"),
  authProvider: text("auth_provider").default("local"),
  role: text("role").default("user").notNull(),
  balance: numeric("balance", { precision: 20, scale: 8 }).default("0").notNull(),
  miningProfit: numeric("mining_profit", { precision: 20, scale: 8 }).default("0").notNull(),
  totalDeposited: numeric("total_deposited", { precision: 20, scale: 8 }).default("0").notNull(),
  totalWithdrawn: numeric("total_withdrawn", { precision: 20, scale: 8 }).default("0").notNull(),
  btcAddress: text("btc_address"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const transactions = pgTable("transactions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").references(() => users.id),
  type: text("type", { enum: ["deposit", "withdrawal", "transfer", "profit"] }).notNull(),
  status: text("status", { enum: ["pending", "completed", "failed"] }).default("pending").notNull(),
  amount: numeric("amount", { precision: 20, scale: 8 }).notNull(),
  txHash: text("tx_hash"),
  recipientId: uuid("recipient_id"), // For VIP transfers
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const platformStats = pgTable("platform_stats", {
  id: integer("id").primaryKey().default(1),
  totalUsers: integer("total_users").default(3000),
  activeMiners: integer("active_miners").default(1250),
  totalBtcMined: numeric("total_btc_mined", { precision: 20, scale: 8 }).default("452.12"),
  totalVisitors: integer("total_visitors").default(15420),
  totalRegistrationsToday: integer("total_registrations_today").default(12),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const notifications = pgTable("notifications", {
  id: uuid("id").defaultRandom().primaryKey(),
  type: text("type").notNull(), // e.g., "registration", "deposit"
  message: text("message").notNull(),
  isRead: boolean("is_read").default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const adminBtcAddresses = pgTable("admin_btc_addresses", {
  id: uuid("id").defaultRandom().primaryKey(),
  address: text("address").notNull().unique(),
  label: text("label"), // e.g., "Cold Storage 1", "Fast Relay"
  isUsed: boolean("is_used").default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const supportTickets = pgTable("support_tickets", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").references(() => users.id),
  message: text("message").notNull(),
  aiResponse: text("ai_response"),
  status: text("status").default("resolved"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const complaints = pgTable("complaints", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").references(() => users.id),
  subject: text("subject").notNull(),
  content: text("content").notNull(),
  status: text("status").default("pending"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const activityLogs = pgTable("activity_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull(),
  action: text("action").notNull(), // "LOGIN", "REGISTER", "DEPOSIT"
  details: text("details"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});


export const platformMembers = pgTable("platform_members", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  fullName: text("full_name").default("").notNull(),
  plan: text("plan").default("Standard (Free)"),
  role: text("role").default("Member"),
  loginCount: integer("login_count").default(0).notNull(),
  registeredAt: timestamp("registered_at").defaultNow().notNull(),
  lastLoginAt: timestamp("last_login_at"),
  source: text("source").default("web"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
