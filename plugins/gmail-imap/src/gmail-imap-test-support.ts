import {
  connectClient,
  type ConnectedClient,
  manualClock
} from "@codevisor/plugin-kit/test-support"

import { startFakeImap } from "./fake-imap-test-support.js"
import { FakeMailbox } from "./fake-mailbox-test-support.js"
import { startFakeSmtp } from "./fake-smtp-test-support.js"
import { createGmailImapServer } from "./gmail-imap-server.js"

export const fakeEmail = "me@example.com"
export const fakeAppPassword = "abcdefghijklmnop"

export interface FakeGmail {
  mailbox: FakeMailbox
  imapPort: number
  smtpPort: number
  close(): Promise<void>
}

export const startFakeGmail = async (): Promise<FakeGmail> => {
  const mailbox = new FakeMailbox(fakeEmail)
  const options = { mailbox, appPassword: fakeAppPassword }
  const servers = await Promise.all([startFakeImap(options), startFakeSmtp(options)])
  return {
    mailbox,
    imapPort: servers[0].port,
    smtpPort: servers[1].port,
    close: async () => {
      await Promise.all(servers.map((server) => server.close()))
    }
  }
}

export const connectGmailImap = (gmail: FakeGmail): Promise<ConnectedClient> =>
  connectClient(
    createGmailImapServer({
      hosts: {
        imap: { host: "127.0.0.1", port: gmail.imapPort, secure: false },
        smtp: { host: "127.0.0.1", port: gmail.smtpPort, secure: false }
      },
      clock: manualClock(),
      pause: async () => undefined
    })
  )

export const accountMeta = (fields: Record<string, unknown> = {}) => ({
  "dev.codevisor/account": {
    id: "account-1",
    fields: { email: fakeEmail, appPassword: "abcd efgh ijkl mnop", ...fields }
  }
})

export const callTool = (
  connected: ConnectedClient,
  name: string,
  args: Record<string, unknown>,
  meta: Record<string, unknown> = accountMeta()
) => connected.client.callTool({ name, arguments: args, _meta: meta })

export const gmailId = (decimal: bigint): string => decimal.toString(16)
