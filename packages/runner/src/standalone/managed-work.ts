import { SavedProjectWork } from "@codevisor/api"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import {
  checkoutPushedBranch,
  machineGitEnvironment,
  recordTurnStartSnapshot,
  restoreSavedWork
} from "@codevisor/worktrees"
import { Schema } from "effect"

import { discoverEndpoints, readStandaloneConfig } from "./standalone-config.js"

const snapshotBudgetMs = 2_000

export const recordTurnStart = async (cwd: string): Promise<void> => {
  const signal = AbortSignal.timeout(snapshotBudgetMs)
  const expired = new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
  await Promise.race([captureTurnStart(cwd, signal), expired]).catch(() => undefined)
}

const captureTurnStart = async (cwd: string, signal: AbortSignal) => {
  const env = await machineGitEnvironment()
  if (!signal.aborted) await recordTurnStartSnapshot(cwd, { env, signal })
}

const request = Schema.decodeUnknownSync(
  Schema.Struct({
    sandboxId: Schema.NonEmptyString,
    workspaceId: Schema.optionalKey(Schema.String),
    archivedId: Schema.NonEmptyString
  })
)

const payload = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      format: Schema.Literal(1),
      sandboxId: Schema.String,
      workspaceId: Schema.optionalKey(Schema.String),
      work: Schema.optionalKey(SavedProjectWork)
    })
  )
)

export const gitIdentity = () => ({
  ...process.env,
  GIT_AUTHOR_NAME: "Codevisor",
  GIT_AUTHOR_EMAIL: "codevisor@localhost",
  GIT_COMMITTER_NAME: "Codevisor",
  GIT_COMMITTER_EMAIL: "codevisor@localhost"
})

export const restoreLegacyWork = async (
  dataDir: string,
  input: string,
  fetchImpl: typeof fetch = fetch
) => {
  const config = readStandaloneConfig(dataDir)
  const project = config.project
  const { sandboxId, workspaceId, archivedId } = request(JSON.parse(input))
  if (!project || project.sandboxId !== sandboxId) throw new Error("Not this runner's sandbox")
  const { api } = await discoverEndpoints(config.serverUrl, fetchImpl)
  const headers = { "x-api-key": config.apiKey, "content-type": "application/json" }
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
  if (workspaceId && saved.workspaceId && saved.workspaceId !== workspaceId)
    throw new Error("Wrong workspace")
  if (saved.work === undefined) return
  if (!("bundle" in saved.work)) {
    await checkoutPushedBranch(project.folderPath, saved.work.branch)
    return
  }
  const { branch, head, snapshot, bundle } = saved.work
  await restoreSavedWork(
    project.folderPath,
    {
      ...(branch === undefined ? {} : { branch }),
      head,
      snapshot,
      bundle: Buffer.from(bundle, "base64")
    },
    gitIdentity()
  )
}
