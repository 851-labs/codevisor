import { describe, expect, it } from "vitest"

import { transferCloudSecrets } from "../src/ops/secret-client.js"
import type { CloudSecrets } from "../src/ops/secret-names.js"
import type { SecretSink } from "../src/ops/secret-sinks.js"
import { bindings, routeTo, secrets, signer, source } from "./secret-transfer-support.js"

describe("transfer client", () => {
  it("writes nothing, and keeps the transfer open, when the Worker lacks the auth secret", async () => {
    routeTo({ [source]: bindings({ BETTER_AUTH_SECRET: "" }) })
    const written: CloudSecrets[] = []
    const sink: SecretSink = { name: "test sink", write: async (value) => void written.push(value) }

    await expect(transferCloudSecrets(signer, source, [sink])).rejects.toThrow(/409/)
    expect(written).toHaveLength(0)
  })

  it("writes the received secrets to every sink and reports only names", async () => {
    routeTo({ [source]: bindings() })
    const written: CloudSecrets[] = []
    const sink: SecretSink = { name: "test sink", write: async (value) => void written.push(value) }

    const report = await transferCloudSecrets(signer, source, [sink])

    expect(written).toHaveLength(1)
    expect(written[0]!.values).toEqual(secrets)
    expect(report.transferred.toSorted()).toEqual(Object.keys(secrets).toSorted())
    expect(JSON.stringify(report)).not.toContain(secrets.GITHUB_CLIENT_SECRET)
  })
})
