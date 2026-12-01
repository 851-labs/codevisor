import { createTransport } from "nodemailer"

import type { GmailImapAccount } from "./gmail-imap-account.js"
import { gmailImapError } from "./gmail-imap-errors.js"
import type { MailHost } from "./gmail-imap-hosts.js"
import type { DeliverableMessage } from "./gmail-imap-outgoing.js"

export type SendMail = (message: DeliverableMessage) => Promise<void>

export const smtpSender =
  (host: MailHost, account: GmailImapAccount): SendMail =>
  async (message) => {
    const transport = createTransport({
      host: host.host,
      port: host.port,
      secure: host.secure,
      auth: { user: account.email, pass: account.appPassword },
      logger: false,
      debug: false,
      connectionTimeout: smtpTimeoutMs
    })
    try {
      await transport.sendMail({ envelope: message.envelope, raw: message.raw })
    } catch (error) {
      throw gmailImapError(smtpError(error))
    } finally {
      transport.close()
    }
  }

const smtpError = (error: unknown): unknown => {
  if (error instanceof Error && "code" in error && error.code === "EAUTH")
    return Object.assign(error, { authenticationFailed: true })

  return error
}

const smtpTimeoutMs = 30_000
