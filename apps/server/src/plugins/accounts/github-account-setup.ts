import type { McpServer, PluginAccount, PluginOAuthSpec } from "@codevisor/api"

import { HttpFailure } from "../../server-context.js"
import { field } from "../../unknown-values.js"
import {
  publicAccount,
  type PluginAccountRecord,
  type PluginAccountStore
} from "./plugin-account-store.js"
import type { AccountChecker, AccountContext, PluginAccountsDeps } from "./plugin-accounts.js"

const githubPlugin = "dev.codevisor/github"

export const githubInstallationUrl = (
  catalogId: string | undefined,
  oauth: PluginOAuthSpec,
  authorizationUrl: string
): string | undefined => {
  if (
    catalogId !== githubPlugin ||
    oauth.provider !== "github-plugin" ||
    oauth.client !== "managed"
  )
    return undefined
  if (!oauth.setupUrl) return undefined

  const picker = new URL(oauth.setupUrl)
  const params = new URL(authorizationUrl).searchParams
  const state = params.get("state")
  const challenge = params.get("code_challenge")
  if (
    picker.origin !== "https://github.com" ||
    picker.username ||
    picker.password ||
    !state ||
    !challenge ||
    params.get("code_challenge_method") !== "S256"
  )
    throw new HttpFailure(500, "GitHub installation isn't configured correctly")

  picker.searchParams.set("state", `${state}.${challenge}`)
  return picker.toString()
}

export const existingGitHubAccount = async (
  store: PluginAccountStore,
  record: PluginAccountRecord
): Promise<PluginAccountRecord | undefined> => {
  if (record.plugin !== githubPlugin || !record.identity) return undefined
  const login = record.identity.toLowerCase()
  const accounts = await store.list(githubPlugin)
  return accounts.find(
    (account) => account.method === "oauth2" && account.identity?.toLowerCase() === login
  )
}

export const withGitHubInstallations = async (
  server: McpServer,
  record: PluginAccountRecord,
  contextOf: (record: PluginAccountRecord) => Promise<AccountContext>,
  check?: AccountChecker
): Promise<PluginAccount> => {
  const account = publicAccount(record)
  if (
    server.catalogId !== githubPlugin ||
    !server.enabled ||
    !check ||
    record.status !== "ok" ||
    record.method !== "oauth2"
  )
    return account

  try {
    const checked = await check(server, await contextOf(record))
    if (checked?.githubInstallations === undefined) return account
    return { ...account, githubInstallations: checked.githubInstallations }
  } catch {
    return account
  }
}

export type PersonalGitHubRemoval = "uninstalled" | "absent" | "unconfirmed"

export const uninstallPersonalGitHub = async (
  record: PluginAccountRecord,
  deps: Pick<PluginAccountsDeps, "vault" | "uninstallPersonalGitHub">
): Promise<PersonalGitHubRemoval | undefined> => {
  if (record.plugin !== githubPlugin || record.method !== "oauth2") return undefined
  if (!record.credential || !deps.uninstallPersonalGitHub) return "unconfirmed"

  try {
    const bundle = await deps.vault.token(record.credential)
    if (bundle.harnessId !== "plugin" || bundle.credential?.managedClient !== "github-plugin")
      return "unconfirmed"

    const result = await deps.uninstallPersonalGitHub(bundle.accessToken)
    const outcome = field(result, "outcome")
    if (outcome === "uninstalled" || outcome === "absent") return outcome
    return "unconfirmed"
  } catch {
    return "unconfirmed"
  }
}
