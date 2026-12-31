import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { captureCommand } from "./commands.ts"

export interface SharedMemory {
  readonly id: string
  readonly attached: number
  readonly creator: number
}

export interface SharedMemorySystem {
  readonly list: () => Promise<ReadonlyArray<SharedMemory>>
  readonly remove: (id: string) => Promise<unknown>
}

const recordsFolder = join(homedir(), ".codevisor-development", "postgres-memory")
const memoryLine = 6
const column = { id: 1, attached: 8, creator: 10 }

const machineMemory: SharedMemorySystem = {
  list: async () => parseSharedMemory(await captureCommand("/usr/bin/ipcs", ["-a", "-m"])),
  remove: (id) => captureCommand("/usr/bin/ipcrm", ["-m", id])
}

export async function rememberPostgresMemory(
  dataDirectory: string,
  records = recordsFolder
): Promise<void> {
  if (process.platform !== "darwin") return

  const lines = (await readFile(join(dataDirectory, "postmaster.pid"), "utf8")).split("\n")
  const id = lines[memoryLine]?.trim().split(/\s+/)[1]
  if (id === undefined) return

  await mkdir(records, { recursive: true })
  await writeFile(join(records, id), lines[0] ?? "")
}

export async function freeKilledPostgresMemory(
  records = recordsFolder,
  system = machineMemory
): Promise<void> {
  if (process.platform !== "darwin") return
  const ours = await readdir(records).catch(() => [])
  if (ours.length === 0) return

  const present = new Map((await system.list()).map((memory) => [memory.id, memory]))
  for (const id of ours) {
    const record = join(records, id)
    const memory = present.get(id)
    const isOurs = memory?.creator === Number(await readFile(record, "utf8").catch(() => ""))
    if (isOurs && memory.attached > 0) continue

    if (isOurs) await system.remove(id).catch(() => undefined)
    await rm(record, { force: true })
  }
}

export function parseSharedMemory(listing: string): ReadonlyArray<SharedMemory> {
  return listing
    .split("\n")
    .filter((line) => /^m\s+\d+\s/.test(line))
    .map((line) => line.split(/\s+/))
    .map((fields) => ({
      id: fields[column.id] ?? "",
      attached: Number(fields[column.attached]),
      creator: Number(fields[column.creator])
    }))
}
