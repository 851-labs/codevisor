import {
  advertisedCapabilities,
  connectClient,
  servedCapabilities
} from "@codevisor/plugin-kit/test-support"
import { expect, it, onTestFinished } from "vitest"

import manifest from "../server.json" with { type: "json" }
import { createPasswordServer } from "./server.js"

it("publishes a guided secret account and classifies writes for the plugin catalog", async () => {
  const { client } = await connectClient(createPasswordServer())
  onTestFinished(() => client.close())

  const spec = manifest._meta["dev.codevisor/plugin"]
  expect(spec.accounts.fields).toMatchObject([
    { key: "serviceAccountToken", type: "secret", required: true }
  ])
  expect(spec.accounts.guide.steps.at(-1)?.fields).toEqual(["serviceAccountToken"])
  expect(advertisedCapabilities(manifest)).toEqual(await servedCapabilities(client))

  const { tools } = await client.listTools()
  expect(tools.filter((tool) => !tool.annotations?.readOnlyHint).map((tool) => tool.name)).toEqual([
    "create_vault",
    "create_password",
    "update_password",
    "move_item",
    "delete_item"
  ])
})
