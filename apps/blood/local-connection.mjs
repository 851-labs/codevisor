import { localProfile as macProfile } from "./mac/profile.mjs"
import { acceptsManagedBoot, managedRecord } from "./managed-record.mjs"
import { acceptsBoot, sameBoot, worktreeRecord } from "./records.mjs"
import { read } from "./worktree-http.mjs"

export function worktreeConnection(repo) {
  return verifyLocal(repo, { lookup: worktreeRecord, accepts: acceptsBoot })
}

export async function managedConnection(home, mode) {
  if (mode !== "interactive" && mode !== "read-only") throw new Error("Invalid connection mode")
  const connection = await verifyLocal(home, {
    lookup: managedRecord,
    accepts: acceptsManagedBoot,
    managed: true
  })
  return { ...connection, mode, profiles: (name) => macProfile(home, name) }
}

async function verifyLocal(root, { lookup, accepts, managed = false }) {
  const record = lookup(root)
  const origin = await verify()
  function checkRecord() {
    const observed = lookup(root)
    if (record.port !== observed.port || !sameBoot(record, observed))
      throw new Error(managed ? "Local server changed" : "Worktree server changed")
  }

  async function verify(observeHealth) {
    if (!managed) process.kill(record.pid, 0)
    const start = observeHealth && performance.now()
    const health = await read(record.port, "health")
    const elapsed = observeHealth && performance.now() - start
    const info = await read(record.port, "info")
    if (!accepts(record, health, info)) throw new Error("The local server identity has changed")
    if (managed) checkRecord()
    if (observeHealth) observeHealth(elapsed)
    return info
  }

  async function checkMachine(observeHealth) {
    checkRecord()
    const info = await verify(observeHealth)
    if (
      info.id !== origin.id ||
      info.machineId !== origin.machineId ||
      info.version !== origin.version
    )
      throw new Error(managed ? "Local machine changed" : "Worktree machine changed")
    return info
  }

  return { record, checkMachine, profiles: root }
}
