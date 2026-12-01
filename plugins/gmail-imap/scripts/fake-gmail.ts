import { createServer } from "node:http"

import { startFakeImap } from "../src/fake-imap-test-support.js"
import { FakeMailbox } from "../src/fake-mailbox-test-support.js"
import { startFakeSmtp } from "../src/fake-smtp-test-support.js"

const email = process.env.FAKE_GMAIL_ADDRESS ?? "tophat@gmail.com"
const appPassword = process.env.FAKE_GMAIL_APP_PASSWORD ?? "abcdefghijklmnop"
const ports = { imap: 11143, smtp: 12525, control: 12580 }

const mailbox = new FakeMailbox(email)
mailbox.userLabels.add("Receipts")
mailbox.deliver({
  from: "Ana Ruiz <ana@acme.test>",
  subject: "Launch plan",
  body: "Can we ship on Friday? I need a yes or no by tomorrow."
})
mailbox.deliver({
  from: "Billing <billing@shop.test>",
  subject: "Your receipt",
  body: "Thanks for your order. Total: $42."
})

await startFakeImap({ mailbox, appPassword }, ports.imap)
await startFakeSmtp({ mailbox, appPassword }, ports.smtp)

createServer((request, response) => {
  let body = ""
  request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")))
  request.on("end", () => {
    if (request.url === "/deliver") {
      const message = mailbox.deliver(JSON.parse(body))
      response.end(JSON.stringify({ messageId: message.msgId.toString(16) }))
      return
    }
    response.end(
      JSON.stringify(
        mailbox.messages.map((message) => ({
          id: message.msgId.toString(16),
          thread: message.thrId.toString(16),
          labels: [...message.labels],
          flags: [...message.flags],
          raw: message.raw.slice(0, 400)
        })),
        null,
        2
      )
    )
  })
}).listen(ports.control, "127.0.0.1")

console.log(
  `Fake Gmail for ${email} (app password ${appPassword}): imap://127.0.0.1:${ports.imap} smtp://127.0.0.1:${ports.smtp}, control http://127.0.0.1:${ports.control}`
)
