import { accountFromMeta, invalidAccountFieldError } from "@codevisor/plugin-kit"

import { appPasswordOf, emailOf, type GmailImapAccount } from "./gmail-imap-account.js"
import { asksForAppPassword, reasonOf, rejectsSignIn } from "./gmail-imap-errors.js"
import type { MailHost } from "./gmail-imap-hosts.js"
import { imapClient } from "./gmail-imap-session.js"

export interface CheckedGmailAccount {
  [key: string]: unknown
  identity: string
  label: string
}

export const checkGmailAccount = async (
  host: MailHost,
  meta: Record<string, unknown> | undefined
): Promise<CheckedGmailAccount> => {
  const fields = accountFromMeta(meta)?.fields ?? {}
  const email = requireEmail(fields.email)
  const appPassword = requireAppPassword(fields.appPassword)

  await signIn(host, { id: "", email, appPassword })
  return { identity: email, label: email }
}

const requireEmail = (value: unknown): string => {
  const email = emailOf(value)
  if (emailPattern.test(email)) return email

  throw invalidAccountFieldError("email", "Enter the full Gmail address, such as you@gmail.com.")
}

const requireAppPassword = (value: unknown): string => {
  const password = appPasswordOf(value)
  if (appPasswordPattern.test(password)) return password

  throw passwordError(
    "That doesn't look like an app password. Google shows it once as 16 letters, in four groups of four; copy all of it."
  )
}

const signIn = async (host: MailHost, account: GmailImapAccount): Promise<void> => {
  const client = imapClient(host, account)
  client.on("error", () => undefined)
  await client.connect().catch(rejectedCheck)
  await client.logout().catch(() => undefined)
}

const rejectedCheck = (error: unknown): never => {
  if (asksForAppPassword(error)) throw passwordError(googlePasswordGiven)
  if (rejectsSignIn(error)) throw passwordError(signInRejected)

  throw passwordError(`Couldn't reach Gmail to check the app password: ${reasonOf(error)}`)
}

const passwordError = (message: string) => invalidAccountFieldError("appPassword", message)

const googlePasswordGiven =
  "Google asked for an app password, not your Google account password. Create one with Create App Password and paste it here."

const signInRejected =
  "Google didn't accept that address and app password. Check the address is the account you created the app password in, or create a new app password and paste it again."

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const appPasswordPattern = /^[a-z]{16}$/i
