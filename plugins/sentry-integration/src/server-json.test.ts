import { readFileSync } from "node:fs"

import {
  advertisedCapabilities,
  connectClient,
  manualClock,
  servedCapabilities
} from "@codevisor/plugin-kit/test-support"
import { expect, it } from "vitest"
import { z } from "zod"

import { createSentryIntegrationServer } from "./sentry-integration-server.js"

const manifest = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"))

const serverJson = manifest("../server.json")
const pollingServerJson = manifest("../../sentry/server.json")

it("publishes a server.json whose capability digest matches what the server serves", async () => {
  const { client } = await connectClient(createSentryIntegrationServer({ clock: manualClock() }))

  expect(advertisedCapabilities(serverJson)).toEqual(await servedCapabilities(client))
  expect(serverJson).toMatchObject({
    name: "dev.codevisor/sentry-integration",
    version: client.getServerVersion()?.version,
    _meta: {
      "dev.codevisor/plugin": {
        bundled: "sentry-integration",
        entry: "dist/main.js",
        featureFlag: "sentryIntegrationPlugin",
        replaces: "dev.codevisor/sentry",
        ageRating: expect.toBeOneOf([4, 9, 13, 16, 18]),
        accounts: {
          oauth: {
            client: "installed",
            provider: "sentry",
            redirectUrl: "https://cloud.codevisor.dev/oauth/plugins/callback"
          },
          fields: []
        }
      }
    }
  })
  await client.close()
})

it("shares the polling Sentry plugin's sign-in, tools and issue events, so moving between them keeps subscriptions working", () => {
  const polling = pluginMeta.parse(pollingServerJson)
  const integration = pluginMeta.parse(serverJson)

  expect(integration.accounts).toEqual(polling.accounts)
  expect(integration.capabilities.tools).toEqual(polling.capabilities.tools)
  expect(integration.capabilities.events).toEqual(
    expect.arrayContaining(polling.capabilities.events)
  )
})

const pluginMeta = z
  .object({
    _meta: z.object({
      "dev.codevisor/plugin": z.object({
        accounts: z.unknown(),
        capabilities: z.object({ tools: z.array(z.unknown()), events: z.array(z.unknown()) })
      })
    })
  })
  .transform((server) => server._meta["dev.codevisor/plugin"])
