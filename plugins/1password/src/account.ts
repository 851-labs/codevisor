import { AuthExpiredError, type Client, createClient, RateLimitExceededError } from "@1password/sdk"
import { accountFromMeta, invalidAccountFieldError } from "@codevisor/plugin-kit"

import manifest from "../server.json" with { type: "json" }
import { moveItem, type MoveInput } from "./move.js"

export interface VaultClient {
  vaults: Pick<Client["vaults"], "list" | "create">
  move: (input: MoveInput) => ReturnType<typeof moveItem>
  items: Pick<Client["items"], "list" | "get" | "create" | "put" | "delete">
}

export type Connect = (token: string) => Promise<VaultClient>

export const connect: Connect = async (auth) => {
  const { items, vaults } = await createClient({
    auth,
    integrationName: "Codevisor",
    integrationVersion: manifest.version
  })
  return { items, vaults, move: (input) => moveItem(auth, input) }
}

export const serviceAccount = (meta: Record<string, unknown> | undefined) => {
  const account = accountFromMeta(meta)
  const token = account?.fields.serviceAccountToken
  if (!account || typeof token !== "string" || !token.trim()) return undefined

  return { id: account.id, token: token.trim() }
}

export const checkAccount = async (open: Connect, meta: Record<string, unknown> | undefined) => {
  const account = serviceAccount(meta)
  if (!account) throw tokenError("Paste your 1Password service account token.")

  const vaults = await open(account.token)
    .then((client) => client.vaults.list())
    .catch((error: unknown) => {
      throw tokenError(
        errorMessage(error, "Couldn't verify the token. Check the full token and your connection.")
      )
    })

  const count = vaults.length === 1 ? "1 vault" : `${vaults.length} vaults`
  return { identity: `${count} · ${account.id.slice(0, 8)}` }
}

export const errorMessage = (error: unknown, fallback: string) => {
  if (error instanceof RateLimitExceededError)
    return "1Password's rate limit was reached. Try again later."
  if (error instanceof AuthExpiredError) return "The 1Password token expired. Connect a new token."
  return fallback
}

const tokenError = (message: string) => invalidAccountFieldError("serviceAccountToken", message)
