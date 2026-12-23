import { GitHubInstallation } from "@codevisor/api"
import { Schema } from "effect"

import { HttpFailure } from "../../server-context.js"
import { field } from "../../unknown-values.js"
import type { AccountCheck, AccountContext } from "./plugin-accounts.js"

export const accountCheckMethod = "codevisor/account/check"
export const accountCheckTimeoutMs = 20_000

export interface AccountCheckConnection {
  readonly request: (
    method: string,
    params: Record<string, unknown>,
    options: { readonly meta: Record<string, unknown>; readonly timeoutMs: number }
  ) => Promise<Record<string, unknown>>
}

export type AccountCheckConnections = (serverId: string) => Promise<AccountCheckConnection>

export interface CheckedPlugin {
  readonly id: string
  readonly name: string
}

export const checkPluginAccount = async (
  connect: AccountCheckConnections,
  plugin: CheckedPlugin,
  account: AccountContext
): Promise<AccountCheck | undefined> => {
  const connection = await connect(plugin.id).catch((cause: unknown) => {
    throw couldNotStart(plugin, cause)
  })
  const reply = await connection
    .request(
      accountCheckMethod,
      {},
      { meta: accountMeta(account), timeoutMs: accountCheckTimeoutMs }
    )
    .catch((cause: unknown) => rejectedOrUnchecked(cause, plugin))
  return reply === undefined ? undefined : accountCheckOf(reply)
}

const accountMetaKey = "dev.codevisor/account"

const accountMeta = (account: AccountContext): Record<string, unknown> => ({
  [accountMetaKey]: account
})

const rejectedOrUnchecked = (cause: unknown, plugin: CheckedPlugin): undefined => {
  const code = field(cause, "code")
  if (code === methodNotFoundCode) return undefined
  if (code !== invalidParamsCode) throw couldNotCheck(plugin, cause)

  const message = cause instanceof Error ? cause.message : "The plugin rejected this account"
  const key = field(field(cause, "data"), "field")
  if (typeof key !== "string") throw new HttpFailure(400, message)
  throw new HttpFailure(400, message, accountFieldInvalidCode, { key })
}

export const accountFieldInvalidCode = "accountFieldInvalid"

const invalidParamsCode = -32602
const methodNotFoundCode = -32601

const couldNotStart = (plugin: CheckedPlugin, cause: unknown): HttpFailure =>
  new HttpFailure(502, `Couldn't start ${plugin.name} to check this account: ${reasonOf(cause)}`)

const couldNotCheck = (plugin: CheckedPlugin, cause: unknown): HttpFailure =>
  new HttpFailure(502, `${plugin.name} couldn't check this account: ${reasonOf(cause)}`)

const reasonOf = (cause: unknown): string =>
  cause instanceof Error && cause.message !== "" ? cause.message : String(cause)

const accountCheckOf = (reply: Record<string, unknown>): AccountCheck => ({
  ...textField(reply, "identity"),
  ...textField(reply, "label"),
  ...routeKeysField(reply),
  ...installationsField(reply)
})

const textField = (reply: Record<string, unknown>, key: "identity" | "label") => {
  const value = reply[key]
  return typeof value === "string" && value !== "" ? { [key]: value } : {}
}

const routeKeysField = (reply: Record<string, unknown>): Pick<AccountCheck, "routeKeys"> => {
  const keys = reply.routeKeys
  if (!Array.isArray(keys)) return {}

  return { routeKeys: keys.filter((key): key is string => typeof key === "string" && key !== "") }
}

const decodeInstallations = Schema.decodeUnknownOption(Schema.Array(GitHubInstallation))

const installationsField = (reply: Record<string, unknown>) => {
  if (reply.githubInstallations === undefined) return {}
  const decoded = decodeInstallations(reply.githubInstallations)
  return decoded._tag === "Some" ? { githubInstallations: decoded.value } : {}
}
