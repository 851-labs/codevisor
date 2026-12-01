import { ImapFlow } from "imapflow"

import type { GmailImapAccount } from "./gmail-imap-account.js"
import { gmailImapError } from "./gmail-imap-errors.js"
import type { MailHost } from "./gmail-imap-hosts.js"

export interface ImapSession {
  inMailbox<T>(mailbox: Mailbox, work: (client: ImapFlow, path: string) => Promise<T>): Promise<T>
  withClient<T>(work: (client: ImapFlow) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export type Mailbox = "all" | "drafts" | "inbox" | "sent"

export const imapClient = (
  host: MailHost,
  account: GmailImapAccount,
  autoIdleDelay = defaultAutoIdleDelayMs
): ImapFlow =>
  new ImapFlow({
    host: host.host,
    port: host.port,
    secure: host.secure,
    auth: { user: account.email, pass: account.appPassword },
    logger: false,
    maxIdleTime: idleRestartMs,
    autoIdleDelay,
    socketTimeout: socketTimeoutMs
  })

export const imapSession = (host: MailHost, account: GmailImapAccount): ImapSession => {
  let connected: Promise<ConnectedClient> | undefined
  const client = (): Promise<ConnectedClient> => {
    connected ??= connect(imapClient(host, account))
    return connected
  }
  const withClient = async <T>(work: (client: ImapFlow) => Promise<T>): Promise<T> => {
    try {
      return await work((await client()).flow)
    } catch (error) {
      throw gmailImapError(error)
    }
  }

  return {
    withClient,
    inMailbox: (mailbox, work) =>
      withClient(async () => {
        const { flow, paths } = await client()
        const lock = await flow.getMailboxLock(paths[mailbox])
        return work(flow, paths[mailbox]).finally(() => lock.release())
      }),
    close: async () => {
      const opened = await connected?.catch(() => undefined)
      await opened?.flow.logout().catch(() => undefined)
    }
  }
}

interface ConnectedClient {
  flow: ImapFlow
  paths: Readonly<Record<Mailbox, string>>
}

const connect = async (flow: ImapFlow): Promise<ConnectedClient> => {
  flow.on("error", () => undefined)
  await flow.connect()
  return { flow, paths: await mailboxPaths(flow) }
}

export const mailboxPaths = async (flow: ImapFlow): Promise<Record<Mailbox, string>> => {
  const mailboxes = await flow.list()
  const pathOf = (specialUse: string, fallback: string): string =>
    mailboxes.find((mailbox) => mailbox.specialUse === specialUse)?.path ?? fallback
  return {
    inbox: "INBOX",
    all: pathOf("\\All", "[Gmail]/All Mail"),
    drafts: pathOf("\\Drafts", "[Gmail]/Drafts"),
    sent: pathOf("\\Sent", "[Gmail]/Sent Mail")
  }
}

export const listeningAutoIdleDelayMs = 250

const defaultAutoIdleDelayMs = 15_000
const idleRestartMs = 5 * 60_000
const socketTimeoutMs = 10 * 60_000
