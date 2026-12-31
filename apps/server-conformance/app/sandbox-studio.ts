import { expect, vi } from "vitest"

import { shaped } from "./reading.js"
import { openCloud, SESSION_TOKEN } from "./stand-in-cloud.js"
import { openContainers, ownSkills, type StandInContainers } from "./stand-in-sandboxes.js"
import { clearForTest, setForTest, temporaryHome } from "./stand-in-server.js"
import { startMachine } from "./tool-machine.js"

export const SLOW = { timeout: 60_000, interval: 50 }

export interface Sandbox {
  readonly id: string
  readonly name: string
  readonly state: string
  readonly error?: string
  readonly plan: ReadonlyArray<string>
  readonly steps: ReadonlyArray<{ readonly stage: string; readonly endedAt?: string }>
  readonly providerMachineId: string
  readonly workspaceId?: string
  readonly remoteProjectId?: string
  readonly deviceId?: string
  readonly agentId?: string
}

interface Choice {
  readonly provider: string
  readonly account: object
  readonly profile: object
}

const AGENT_FOLDERS = [
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "PI_CODING_AGENT_DIR",
  "GROK_HOME"
]

export const openStudio = async (choose: (containers: StandInContainers) => Promise<Choice>) => {
  setForTest("HOME", temporaryHome())
  setForTest("SHELL", "/bin/sh")
  clearForTest(AGENT_FOLDERS)
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  setForTest("BLOOD_SERVER_SANDBOXES_EVERY_MS", "500")
  const cloud = await openCloud()
  const containers = await openContainers(cloud)
  const { provider, account, profile } = await choose(containers)
  const studio = await startMachine({
    id: "machine-studio",
    project: "studio-project",
    services: ownSkills()
  })
  const joined = await studio.post("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN,
    machineName: "Studio"
  })
  expect(joined.body).toHaveProperty("deviceId")
  const { deviceId } = shaped<{ deviceId: string }>(joined.body)
  await cloud.waitForLine(deviceId)
  const accountId = await saved(studio, "/v1/sandbox-accounts", {
    provider,
    label: "Studio",
    values: account
  })
  const profileId = await saved(studio, "/v1/sandbox-profiles", {
    name: " Small Box ",
    provider,
    accountId,
    values: profile
  })
  expect(await studio.get("/v1/sandbox-profiles")).toMatchObject({
    profiles: [{ id: profileId, name: "Small Box", values: profile }]
  })

  const sandbox = async (id: string) => shaped<Sandbox>(await studio.get(`/v1/sandboxes/${id}`))
  const settled = async (id: string, state: string) => {
    await vi.waitFor(async () => {
      const now = await sandbox(id)
      expect(now.error ?? now.state).toBe(state)
    }, SLOW)
    return sandbox(id)
  }
  const create = async (more: object = {}) => {
    const created = await studio.post("/v1/sandboxes", {
      profileId,
      projectId: "studio-project",
      ...more
    })
    expect(created).toMatchObject({ status: 202, body: { state: "creating" } })
    return shaped<Sandbox>(created.body)
  }
  return { cloud, containers, studio, deviceId, profileId, sandbox, settled, create }
}

type Studio = Awaited<ReturnType<typeof startMachine>>

const saved = async (studio: Studio, path: string, record: object): Promise<string> => {
  const answer = await studio.post(path, record)
  expect(answer).toMatchObject({ status: 201 })
  return shaped<{ id: string }>(answer.body).id
}
