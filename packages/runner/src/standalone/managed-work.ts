import { SavedProjectWork } from "@codevisor/api"
import {
  openForDevice,
  parseSealedPackage,
  sealForDevices
} from "@codevisor/cloud-crypto/sealed-package"
import { restoreSavedWork, saveWork } from "@codevisor/worktrees"
import { Schema } from "effect"

import { discoverEndpoints, readStandaloneConfig } from "./standalone-config.js"

const request = Schema.decodeUnknownSync(
  Schema.Struct({
    sandboxId: Schema.NonEmptyString,
    workspaceId: Schema.optionalKey(Schema.String),
    archivedId: Schema.optionalKey(Schema.NonEmptyString),
    recipients: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({ deviceId: Schema.NonEmptyString, publicKey: Schema.NonEmptyString })
      )
    )
  })
)

const payload = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      format: Schema.Literal(1),
      sandboxId: Schema.String,
      work: SavedProjectWork
    })
  )
)

export const snapshotEnvironment = () => ({
  ...process.env,
  GIT_AUTHOR_NAME: "Codevisor",
  GIT_AUTHOR_EMAIL: "codevisor@localhost",
  GIT_COMMITTER_NAME: "Codevisor",
  GIT_COMMITTER_EMAIL: "codevisor@localhost"
})

export const managedWork = async (
  dataDir: string,
  input: string,
  fetchImpl: typeof fetch = fetch
) => {
  const config = readStandaloneConfig(dataDir)
  const project = config.project
  const { sandboxId, workspaceId, archivedId, recipients } = request(JSON.parse(input))
  if (!project || project.sandboxId !== sandboxId) throw new Error("Not this runner's sandbox")
  const { api } = await discoverEndpoints(config.serverUrl, fetchImpl)
  const headers = { "x-api-key": config.apiKey, "content-type": "application/json" }
  if (archivedId) {
    const response = await fetchImpl(
      api + "/api/machine/sandbox-archives/" + encodeURIComponent(archivedId) + "/claim",
      {
        method: "POST",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(120_000)
      }
    )
    if (!response.ok) throw new Error("Could not retrieve saved work")
    const { sealed } = Schema.decodeUnknownSync(Schema.Struct({ sealed: Schema.String }))(
      await response.json()
    )
    const envelope = parseSealedPackage(sealed)
    const saved = payload(
      new TextDecoder().decode(
        openForDevice(config.secretKey, config.deviceId, envelope.sender, envelope)
      )
    )
    if (saved.sandboxId !== archivedId) throw new Error("Wrong archive for this project")
    const { branch, head, snapshot, bundle } = saved.work
    await restoreSavedWork(
      project.folderPath,
      {
        ...(branch === undefined ? {} : { branch }),
        head,
        snapshot,
        bundle: Buffer.from(bundle, "base64")
      },
      snapshotEnvironment()
    )
    return
  }
  if (!recipients?.length) throw new Error("No device can receive this work")
  const work = await saveWork(project.folderPath, snapshotEnvironment())
  if (work.bundle.byteLength > 32 * 1024 * 1024) throw new Error("Unpushed work exceeds 32 MB")
  const archive = sealForDevices(
    config.secretKey,
    recipients,
    new TextEncoder().encode(
      JSON.stringify({
        format: 1,
        sandboxId,
        workspaceId,
        work: { ...work, bundle: work.bundle.toString("base64") },
        chatFiles: []
      })
    )
  )
  const response = await fetchImpl(
    api + "/api/machine/sandbox-archive/" + encodeURIComponent(sandboxId),
    {
      method: "PUT",
      headers,
      redirect: "error",
      body: JSON.stringify(archive),
      signal: AbortSignal.timeout(120_000)
    }
  )
  if (!response.ok) throw new Error("Cloud didn't save the sandbox's work")
}
