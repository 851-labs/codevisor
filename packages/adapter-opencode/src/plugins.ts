import { Schema } from "effect"

import { responseList } from "./internal.js"
import type { OpenCodeServer } from "./server.js"

const PLUGIN_POLL_MS = 25
const PLUGIN_ATTEMPTS = 200

const plugins = responseList(Schema.Struct({ id: Schema.String }))

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())

export const waitForPlugins = async (
  server: OpenCodeServer,
  location: string,
  wait: (ms: number) => Promise<void> = delay
): Promise<void> => {
  for (let attempt = 1; attempt < PLUGIN_ATTEMPTS; attempt += 1) {
    if (plugins(await server.request("/api/plugin", { location })).length > 0) return
    await wait(PLUGIN_POLL_MS)
  }
}
