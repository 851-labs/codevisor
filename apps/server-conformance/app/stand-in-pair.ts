import { expect, vi } from "vitest"

import { shaped } from "./reading.js"
import type { StandInChat } from "./stand-in-chats.js"
import { SESSION_TOKEN } from "./stand-in-cloud.js"
import { PATIENCE, type startSandbox } from "./stand-in-sandbox.js"
import { setForTest } from "./stand-in-server.js"
import { startMachine } from "./tool-machine.js"

type Sandbox = Awaited<ReturnType<typeof startSandbox>>

export const cloudSummary = (chat: StandInChat, projectId: string, more: object = {}) => ({
  id: chat.id,
  projectId,
  title: "Fix the shop",
  harnessId: "codex",
  serverId: "sandbox",
  origin: "codevisor",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...more
})

export const joinedLaptop = async (sandbox: Sandbox) => {
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  const laptop = await startMachine({ id: "machine-laptop", project: "laptop-project" })
  const body = { serverUrl: sandbox.cloud.url, sessionToken: SESSION_TOKEN, machineName: "Laptop" }
  const { deviceId } = shaped<{ deviceId: string }>(
    (await laptop.post("/v1/cloud/connect", body)).body
  )
  await sandbox.cloud.waitForLine(deviceId)
  await vi.waitFor(async () => {
    expect(
      shaped<{ machines: Array<object> }>(await laptop.get("/v1/machines")).machines
    ).toHaveLength(2)
  }, PATIENCE)
  return laptop
}
