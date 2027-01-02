import { readdir, readFile, readlink } from "node:fs/promises"

export interface RunningProcess {
  readonly pid: number
  readonly parent: number
  readonly name: string
  readonly cpuSeconds: number
  readonly writesTo: ReadonlyArray<string>
}

export const runningProcesses = async (
  folder = "/proc"
): Promise<ReadonlyArray<RunningProcess>> => {
  const entries = await readdir(folder).catch((): Array<string> => [])
  const pids = entries.filter((name) => /^\d+$/.test(name))
  const found = await Promise.all(pids.map((pid) => processIn(folder, pid)))
  return found.filter((process) => process !== undefined)
}

export const withDescendants = (
  processes: ReadonlyArray<RunningProcess>,
  roots: ReadonlyArray<number>
): ReadonlyArray<RunningProcess> => {
  const found = new Set(roots)
  let size = 0
  while (size !== found.size) {
    size = found.size
    for (const { pid, parent } of processes) if (found.has(parent)) found.add(pid)
  }
  return processes.filter(({ pid }) => found.has(pid))
}

const ticksPerSecond = 100
const savedStdoutInDash = "10"
const outputDescriptors = ["1", "2", savedStdoutInDash]

const outputsOf = async (descriptors: string): Promise<ReadonlyArray<string>> => {
  const links = outputDescriptors.map((number) =>
    readlink(`${descriptors}/${number}`).catch(() => undefined)
  )
  return (await Promise.all(links)).filter((path) => path !== undefined)
}

const processIn = async (folder: string, pid: string): Promise<RunningProcess | undefined> => {
  const stat = await readFile(`${folder}/${pid}/stat`, "utf8").catch(() => undefined)
  if (stat === undefined) return undefined
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  const ticks = fields.slice(11, 15).reduce((sum, value) => sum + Number(value), 0)
  return {
    pid: Number(pid),
    parent: Number(fields[1]),
    name: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")),
    cpuSeconds: ticks / ticksPerSecond,
    writesTo: await outputsOf(`${folder}/${pid}/fd`)
  }
}
