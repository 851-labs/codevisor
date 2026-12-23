import type { PluginOAuthSpec } from "@codevisor/api"

import { HttpFailure } from "../../server-context.js"
import type { PluginAccountRecord, PluginAccountStore } from "./plugin-account-store.js"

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
