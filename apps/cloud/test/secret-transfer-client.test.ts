import { describe, expect, it } from "vitest"

import { transferCloudSecrets } from "../src/ops/secret-client.js"
import type { CloudSecrets } from "../src/ops/secret-names.js"
import type { SecretSink } from "../src/ops/secret-sinks.js"
import { bindings, routeTo, secrets, signer, source } from "./secret-transfer-support.js"

const recordingSink = (ready = true) => {
  const written: CloudSecrets[] = []
  const sink: SecretSink = {
    name: "test sink",
    check: async () => {
      if (!ready) throw new Error("FLY_API_TOKEN is empty")
    },
    write: async (value) => void written.push(value)
  }
  return { sink, written }
}

describe("transfer client", () => {
  it("never calls the Worker when a destination can't be written, and keeps the transfer open", async () => {
    routeTo({ [source]: bindings() })
    const broken = recordingSink(false)

    await expect(transferCloudSecrets(signer, source, [broken.sink])).rejects.toThrow(
      /test sink isn't ready, so the Worker wasn't called: FLY_API_TOKEN is empty/
    )
    expect(broken.written).toHaveLength(0)
  })

  it("stops before the call when the Worker couldn't finish the transfer", async () => {
    routeTo({ [source]: bindings({ BETTER_AUTH_SECRET: "" }) })
    const { sink, written } = recordingSink()

    await expect(transferCloudSecrets(signer, source, [sink])).rejects.toThrow(
      /lacks BETTER_AUTH_SECRET/
    )
    expect(written).toHaveLength(0)
  })

  it("then transfers once to every destination and reports only names", async () => {
    routeTo({ [source]: bindings() })
    const { sink, written } = recordingSink()

    const report = await transferCloudSecrets(signer, source, [sink])

    expect(written[0]!.values).toEqual(secrets)
    expect(report.transferred.toSorted()).toEqual(Object.keys(secrets).toSorted())
    expect(JSON.stringify(report)).not.toContain(secrets.GITHUB_CLIENT_SECRET)
    await expect(transferCloudSecrets(signer, source, [sink])).rejects.toThrow(/already been used/)
  })
})
