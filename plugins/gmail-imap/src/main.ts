import { serveStdio } from "@codevisor/plugin-kit"

import { gmailHostsFrom } from "./gmail-imap-hosts.js"
import { createGmailImapServer } from "./gmail-imap-server.js"

await serveStdio(
  createGmailImapServer({ hosts: gmailHostsFrom(process.env) }),
  process.stdin,
  process.stdout
)
