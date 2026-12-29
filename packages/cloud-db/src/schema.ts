import { relations, sql } from "drizzle-orm"
import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  index,
  uniqueIndex,
  primaryKey,
  check
} from "drizzle-orm/pg-core"

const epochMilliseconds = (name: string) => bigint(name, { mode: "number" })
const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" })

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: instant("created_at").defaultNow().notNull(),
  updatedAt: instant("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull()
})

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: instant("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" })
  },
  (table) => [index("session_userId_idx").on(table.userId)]
)

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: instant("access_token_expires_at"),
    refreshTokenExpiresAt: instant("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull()
  },
  (table) => [
    index("account_userId_idx").on(table.userId),
    uniqueIndex("account_provider_identity_idx").on(table.providerId, table.accountId)
  ]
)

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull()
  },
  (table) => [uniqueIndex("verification_identifier_idx").on(table.identifier)]
)

export const deviceCode = pgTable("device_code", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull(),
  userCode: text("user_code").notNull(),
  userId: text("user_id"),
  expiresAt: instant("expires_at").notNull(),
  status: text("status").notNull(),
  lastPolledAt: instant("last_polled_at"),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope")
})

export const apikey = pgTable(
  "apikey",
  {
    id: text("id").primaryKey(),
    configId: text("config_id").default("default").notNull(),
    name: text("name"),
    start: text("start"),
    referenceId: text("reference_id").notNull(),
    prefix: text("prefix"),
    key: text("key").notNull(),
    refillInterval: integer("refill_interval"),
    refillAmount: integer("refill_amount"),
    lastRefillAt: instant("last_refill_at"),
    enabled: boolean("enabled").default(true),
    rateLimitEnabled: boolean("rate_limit_enabled").default(true),
    rateLimitTimeWindow: integer("rate_limit_time_window").default(86400000),
    rateLimitMax: integer("rate_limit_max").default(10),
    requestCount: integer("request_count").default(0),
    remaining: integer("remaining"),
    lastRequest: instant("last_request"),
    expiresAt: instant("expires_at"),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
    permissions: text("permissions"),
    metadata: text("metadata")
  },
  (table) => [
    index("apikey_configId_idx").on(table.configId),
    index("apikey_referenceId_idx").on(table.referenceId),
    index("apikey_key_idx").on(table.key)
  ]
)

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account)
}))

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, { fields: [session.userId], references: [user.id] })
}))

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, { fields: [account.userId], references: [user.id] })
}))

export const pluginReports = pgTable(
  "plugin_reports",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    pluginId: text("plugin_id").notNull(),
    pluginName: text("plugin_name").notNull(),
    reason: text("reason").notNull(),
    details: text("details").notNull().default(""),
    createdAt: epochMilliseconds("created_at").notNull(),
    notifiedAt: epochMilliseconds("notified_at")
  },
  (table) => [
    index("plugin_reports_pending").on(table.notifiedAt, table.createdAt),
    index("plugin_reports_user_time").on(table.userId, table.createdAt)
  ]
)

export const pluginBlocks = pgTable(
  "plugin_blocks",
  {
    targetKind: text("target_kind").notNull(),
    target: text("target").notNull(),
    reason: text("reason").notNull().default("This plugin is unavailable on iOS."),
    createdAt: epochMilliseconds("created_at")
      .notNull()
      .default(sql`((extract(epoch from now()) * 1000)::bigint)`)
  },
  (table) => [
    primaryKey({ columns: [table.targetKind, table.target] }),
    check("plugin_blocks_kind", sql`${table.targetKind} IN ('plugin', 'publisher')`)
  ]
)

export const pluginAgeRatings = pgTable(
  "plugin_age_ratings",
  {
    pluginId: text("plugin_id").primaryKey(),
    minimumAge: integer("minimum_age").notNull()
  },
  (table) => [check("plugin_age_values", sql`${table.minimumAge} IN (4, 9, 13, 16, 18)`)]
)

export const pluginPublisherBlocks = pgTable(
  "plugin_publisher_blocks",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    publisher: text("publisher").notNull(),
    createdAt: epochMilliseconds("created_at").notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.publisher] })]
)

export const pluginConsents = pgTable(
  "plugin_consents",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pluginId: text("plugin_id").notNull(),
    consentKey: text("consent_key").notNull(),
    noticeVersion: integer("notice_version").notNull(),
    metadata: text("metadata").notNull().default("{}"),
    createdAt: epochMilliseconds("created_at").notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.pluginId, table.consentKey] })]
)

export const tunnelEndpoint = pgTable(
  "tunnel_endpoint",
  {
    endpointId: text("endpoint_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    kind: text("kind").notNull(),
    updatedAt: epochMilliseconds("updated_at").notNull()
  },
  (table) => [index("tunnel_endpoint_user_device").on(table.userId, table.deviceId)]
)

export const machineInvite = pgTable(
  "machine_invite",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdByDeviceId: text("created_by_device_id").notNull(),
    createdByName: text("created_by_name").notNull(),
    createdAt: epochMilliseconds("created_at").notNull(),
    expiresAt: epochMilliseconds("expires_at").notNull(),
    redeemedAt: epochMilliseconds("redeemed_at"),
    redeemedDeviceId: text("redeemed_device_id"),
    ephemeralProvider: text("ephemeral_provider"),
    sandboxId: text("sandbox_id")
  },
  (table) => [index("machine_invite_user_expires").on(table.userId, table.expiresAt)]
)

export const inbox = pgTable(
  "inbox",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    plugin: text("plugin").notNull(),
    accountId: text("account_id").notNull(),
    ingress: text("ingress").notNull(),
    createdAt: epochMilliseconds("created_at").notNull()
  },
  (table) => [
    uniqueIndex("inbox_user_target").on(table.userId, table.plugin, table.accountId, table.ingress)
  ]
)

export const inboxRoute = pgTable(
  "inbox_route",
  {
    inboxId: text("inbox_id")
      .notNull()
      .references(() => inbox.id, { onDelete: "cascade" }),
    route: text("route").notNull(),
    routeKey: text("route_key").notNull(),
    createdAt: epochMilliseconds("created_at").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.inboxId, table.route, table.routeKey] }),
    index("inbox_route_lookup").on(table.route, table.routeKey)
  ]
)

export const sentryInstallation = pgTable("sentry_installation", {
  uuid: text("uuid").primaryKey(),
  organizationId: text("organization_id").notNull(),
  createdAt: epochMilliseconds("created_at").notNull()
})

export const oauthFlow = pgTable(
  "oauth_flow",
  {
    flowId: text("flow_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    app: text("app"),
    opensApp: boolean("opens_app").notNull().default(false),
    expiresAt: epochMilliseconds("expires_at").notNull()
  },
  (table) => [index("oauth_flow_user_expires").on(table.userId, table.expiresAt)]
)

export const authRateLimit = pgTable(
  "auth_rate_limit",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    windowStart: epochMilliseconds("window_start").notNull()
  },
  (table) => [index("auth_rate_limit_window").on(table.windowStart)]
)

export * from "./oauth-server-schema.js"
export * from "./chat-schema.js"
export * from "./sandbox-schema.js"

export const iosRelease = pgTable(
  "ios_release",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    machineId: text("machine_id").notNull(),
    digest: text("digest").notNull().unique(),
    title: text("title").notNull(),
    bundleId: text("bundle_id").notNull(),
    version: text("version").notNull(),
    size: integer("size").notNull(),
    parts: text("parts").array().notNull().default([]),
    received: integer("received").notNull().default(0),
    expiresAt: epochMilliseconds("expires_at").notNull()
  },
  (table) => [
    index("ios_release_owner").on(table.userId, table.expiresAt),
    index("ios_release_expiry").on(table.expiresAt)
  ]
)
