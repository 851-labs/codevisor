import { GmailApiError } from "@codevisor/plugin-gmail/gmail-api"
import { GmailToolError } from "@codevisor/plugin-gmail/gmail-labels"

import { rejectedAppPassword } from "./gmail-imap-account.js"

export const gmailImapError = (error: unknown): Error => {
  if (error instanceof GmailApiError || error instanceof GmailToolError) return error
  if (rejectsSignIn(error)) return new GmailApiError(unauthorized, rejectedAppPassword)

  return new GmailApiError(upstreamFailed, `Gmail returned an error: ${reasonOf(error)}`)
}

export const rejectsSignIn = (error: unknown): boolean =>
  fieldOf(error, "authenticationFailed") === true

export const asksForAppPassword = (error: unknown): boolean =>
  /application-specific password/i.test(textField(error, "responseText"))

export const reasonOf = (error: unknown): string => {
  const responseText = textField(error, "responseText")
  if (responseText !== "") return responseText

  return error instanceof Error ? error.message : String(error)
}

const fieldOf = (error: unknown, key: string): unknown =>
  typeof error === "object" && error !== null ? Reflect.get(error, key) : undefined

const textField = (error: unknown, key: string): string => {
  const value = fieldOf(error, key)
  return typeof value === "string" ? value : ""
}

const unauthorized = 401
const upstreamFailed = 502
