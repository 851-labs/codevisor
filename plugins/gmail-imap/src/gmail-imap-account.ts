import { accountFromMeta } from "@codevisor/plugin-kit"

export interface GmailImapAccount {
  id: string
  email: string
  appPassword: string
}

export const gmailImapAccount = (
  meta: Record<string, unknown> | undefined
): GmailImapAccount | undefined => {
  const account = accountFromMeta(meta)
  const email = emailOf(account?.fields.email)
  const appPassword = appPasswordOf(account?.fields.appPassword)
  if (account === undefined || email === "" || appPassword === "") return undefined

  return { id: account.id, email, appPassword }
}

export const emailOf = (value: unknown): string =>
  typeof value === "string" ? value.trim().toLowerCase() : ""

export const appPasswordOf = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/g, "") : ""

export const missingGmailAccount =
  "A connected Gmail account is required. Add one from Settings › Plugins › Gmail."

export const rejectedAppPassword =
  "Google rejected the app password. Create a new one and update the account in Settings › Plugins › Gmail."
