import { realtimeSigner } from "@codevisor/cloud-realtime"

import { transferCloudSecrets, verified, verifyCloudSecrets } from "../src/ops/secret-client.ts"
import { flySink, onePasswordSink, type SecretSink } from "../src/ops/secret-sinks.ts"

const required = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value === "") {
    console.error(`${name} is not set`)
    process.exit(1)
  }
  return value
}

const sinks = (): SecretSink[] => {
  const vault = process.env.OP_VAULT ?? ""
  const backup =
    vault === "" || (process.env.OP_SERVICE_ACCOUNT_TOKEN ?? "") === ""
      ? []
      : [
          onePasswordSink(
            vault,
            `Codevisor Cloud secrets (${new Date().toISOString().slice(0, 10)})`
          )
        ]
  return [flySink(required("FLY_APP"), process.env.FLYCTL ?? "flyctl"), ...backup]
}

const signer = realtimeSigner(required("REALTIME_SIGNING_KEY"))
const command = process.argv[2]

if (command === "transfer") {
  const report = await transferCloudSecrets(signer, required("SOURCE_URL"), sinks())
  console.log(`Transferred: ${report.transferred.join(", ")}`)
  console.log(`Not set on the Worker: ${report.missing.join(", ") || "none"}`)
  console.log(`Written to: ${report.sinks.join(", ")}`)
} else if (command === "verify") {
  const report = await verifyCloudSecrets(signer, required("SOURCE_URL"), required("TARGET_URL"))
  console.log(JSON.stringify(report, null, 2))
  if (!verified(report)) {
    console.error("The target doesn't hold the same secrets as the source.")
    process.exit(1)
  }
  console.log("The target holds the same secrets, and session signatures verify both ways.")
} else {
  console.error("Usage: bun scripts/cloud-secrets.ts transfer|verify")
  process.exit(1)
}
