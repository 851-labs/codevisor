import * as fs from "node:fs"

const notesBeside = (log) => `${log}.playing`

const note = (change) =>
  fs.appendFileSync(
    notesBeside(process.env.FAKE_AGENT_LOG),
    `${JSON.stringify({ change, pid: process.pid })}\n`
  )

const noting = async (change, work) => {
  note(change)
  try {
    return await work()
  } finally {
    note(-change)
  }
}

export const whilePlaying = (work) => noting(1, work)
export const whileWaiting = (work) => noting(-1, work)

const isRunning = (pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

export const isAnyPlaying = (log) => {
  const path = notesBeside(log)
  if (!fs.existsSync(path)) return false

  const lines = fs.readFileSync(path, "utf8").split("\n").slice(0, -1)
  const byProcess = Map.groupBy(
    lines.map((line) => JSON.parse(line)),
    ({ pid }) => pid
  )
  return [...byProcess].some(
    ([pid, notes]) => notes.reduce((sum, { change }) => sum + change, 0) > 0 && isRunning(pid)
  )
}
