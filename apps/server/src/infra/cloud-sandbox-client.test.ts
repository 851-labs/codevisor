import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { CloudSandboxError, makeCloudSandboxClient } from "./cloud-sandbox-client.js"
import { tempDirectory } from "./mcp-oauth-test-support.js"

const clientWhoseFetchFailsWith = async (cause: Error) => {
  const dataDir = await tempDirectory()
  const identity = {
    serverUrl: "https://codevisor.dev",
    deviceId: "device",
    publicKey: "public",
    secretKey: "secret",
    apiKey: "key"
  }
  await writeFile(join(dataDir, "cloud.json"), JSON.stringify(identity))
  return makeCloudSandboxClient({ dataDir, env: {}, fetch: () => Promise.reject(cause) })
}

describe("reaching Codevisor Cloud for sandboxes", () => {
  it.each([
    {
      cause: new TypeError("fetch failed", { cause: new Error("Connect Timeout Error") }),
      status: 503,
      message:
        "Couldn't reach Codevisor Cloud. Check this machine's network connection and try again."
    },
    {
      cause: new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      status: 504,
      message: "Codevisor Cloud took too long to answer. Try again in a moment."
    }
  ])("answers $status for $cause.message", async ({ cause, status, message }) => {
    const client = await clientWhoseFetchFailsWith(cause)

    const failure = await client
      .exchange("GET", "/api/sandboxes/one")
      .catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(CloudSandboxError)
    expect(failure).toMatchObject({ status, message, cause })
  })
})
