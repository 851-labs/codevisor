import { expect, it } from "vitest"

import { gmailHosts, gmailHostsFrom } from "./gmail-imap-hosts.js"

it("connects to Gmail unless the environment points it at another server", () => {
  expect(gmailHostsFrom({})).toEqual(gmailHosts)
  expect(
    gmailHostsFrom({
      CODEVISOR_GMAIL_IMAP_URL: "imap://127.0.0.1:1143",
      CODEVISOR_GMAIL_SMTP_URL: "smtps://mail.test:2465"
    })
  ).toEqual({
    imap: { host: "127.0.0.1", port: 1143, secure: false },
    smtp: { host: "mail.test", port: 2465, secure: true }
  })
})
