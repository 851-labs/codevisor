import { readFileSync } from "node:fs"

import {
  advertisedCapabilities,
  connectClient,
  manualClock,
  servedCapabilities
} from "@codevisor/plugin-kit/test-support"
import { expect, it } from "vitest"

import { createGmailImapServer } from "./gmail-imap-server.js"

const serverJson: unknown = JSON.parse(
  readFileSync(new URL("../server.json", import.meta.url), "utf8")
)
it("publishes a server.json whose capability digest matches what the server serves", async () => {
  const { client } = await connectClient(createGmailImapServer({ clock: manualClock() }))

  expect(advertisedCapabilities(serverJson)).toEqual(await servedCapabilities(client))
  expect(serverJson).toMatchObject({
    name: "dev.codevisor/gmail-imap",
    version: client.getServerVersion()?.version,
    _meta: {
      "dev.codevisor/plugin": {
        bundled: "gmail-imap",
        entry: "dist/main.js",
        accounts: { fields: [{ key: "email" }, { key: "appPassword", type: "secret" }] }
      }
    }
  })
  await client.close()
})
