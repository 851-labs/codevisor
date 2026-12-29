import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { localServer } from "../local-server-fixture.mjs"
import { managedRecord } from "../managed-record.mjs"
import { worktreeRecord } from "../records.mjs"

export async function managedServer(t, options) {
  const server = await localServer(t, options)
  const home = join(server.root, "home")
  const address = worktreeRecord(server.root)
  Object.assign(server.pages.get("/v1/info"), { platform: "darwin", bindHost: "0.0.0.0" })
  Object.assign(server.pages.get("/v1/health"), { appOwned: true, serviceManaged: true })

  await publishBoot(home, address)
  return { ...server, home, record: managedRecord(home) }
}

async function publishBoot(home, { pid, port, bootId }) {
  const data = join(home, ".codevisor", "data")
  await mkdir(data, { recursive: true, mode: 0o700 })

  const databasePath = join(data, "codevisor-server.sqlite")
  const owner = { pid, bootId, databasePath, appOwned: true }
  const startup = {
    pid,
    bootId,
    version: 1,
    stage: "ready",
    state: "ready",
    completed: 6,
    total: 7
  }
  await publish(databasePath + ".server-owner.json", owner, 0o644)
  await publish(join(data, "server-startup.json"), startup, 0o600)
  await publish(join(data, "server-port.json"), { pid, port, bootId }, 0o600)
}

function publish(path, record, mode) {
  return writeFile(path, JSON.stringify(record) + "\n", { flag: "wx", mode })
}
