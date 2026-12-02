import { execFile, execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { promisify } from "node:util"

import { stopProcessTree } from "../packages/processes/src/index.mjs"

export const quietLimitMs = 5 * 60_000

const pollIntervalMs = 5_000
const defaultSampleSeconds = 3
const sampledProcessLimit = 12
const captureTimeoutMs = 60_000
const exitLimitMs = 10_000

const pipeCapacityProbe = `
import os, fcntl, errno
r, w = os.pipe()
fcntl.fcntl(w, fcntl.F_SETFL, os.O_NONBLOCK)
total = 0
try:
    while True:
        total += os.write(w, b"x" * 256)
except OSError as e:
    if e.errno != errno.EAGAIN:
        raise
print(total)
`

export async function runRetryingStall(command, args, options) {
  const first = await runAttempt(command, args, options, 1)
  if (!first.stalled || first.error) return first

  announce(
    "warning",
    "swift:test stalled, retrying once",
    `${[command, ...args].join(" ")} printed nothing for ${quietDescription(options)} and was stopped; ` +
      `retrying it once. The stalled attempt's diagnostics are in ${first.diagnostics}, uploaded with the job's check logs`
  )
  const second = await runAttempt(command, args, options, 2)
  return { ...second, retried: true }
}

export function announce(level, title, message) {
  if (process.env.GITHUB_ACTIONS === "true") console.log(`::${level} title=${title}::${message}`)
  console.error(`${title}: ${message}`)
}

export function runWatched(command, args, options) {
  const { cwd, quietLimit = quietLimitMs, ...stall } = options
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["inherit", "pipe", "pipe"]
    })
    const watch = outputWatch(quietLimit)
    child.stdout.on("data", (chunk) => watch.forward(process.stdout, chunk))
    child.stderr.on("data", (chunk) => watch.forward(process.stderr, chunk))
    let stopping = Promise.resolve()
    const timer = setInterval(
      () => {
        if (!watch.claimStall()) return
        clearInterval(timer)
        stopping = stopStalled({
          ...stall,
          pid: child.pid,
          command,
          args,
          quietMs: watch.quietMs()
        })
      },
      Math.min(pollIntervalMs, quietLimit / 2)
    )
    child.once("error", (error) => {
      clearInterval(timer)
      resolveRun({ status: 1, error, stalled: false })
    })
    child.once("close", (status, signal) => {
      clearInterval(timer)
      const result = { status, signal, stalled: watch.stalled() }
      stopping.then(
        () => resolveRun(result),
        (error) => resolveRun({ ...result, error })
      )
    })
  })
}

async function runAttempt(command, args, options, attempt) {
  const diagnostics = join(options.diagnostics, `attempt-${attempt}`)
  const result = await runWatched(command, args, { ...options, diagnostics })
  return { ...result, diagnostics, retried: false }
}

function quietDescription(options) {
  const quietLimit = options.quietLimit ?? quietLimitMs
  if (quietLimit < 60_000) return `${quietLimit / 1000}s`
  return `${quietLimit / 60_000} min`
}

export async function reportStall(stall) {
  const { pid, command, args, quietMs, diagnostics, lockFiles = [] } = stall
  mkdirSync(diagnostics, { recursive: true })
  const tree = processTree(pid)
  const helpers = launchdHelpers()
  const sampleSeconds = stall.sampleSeconds ?? defaultSampleSeconds
  const samples = await sampleAll(liveProcesses([...tree, ...helpers]), diagnostics, sampleSeconds)
  const summary = [
    `${[command, ...args].join(" ")} printed nothing for ${Math.round(quietMs / 1000)}s`,
    section(processTreeTitle, await processTable(tree)),
    section("Build helpers launchd started outside the tree", await processTable(helpers)),
    section("Build locks", await lockHolders(lockFiles)),
    section("Machine", await machineState()),
    ...samples.map((sample) =>
      section(
        `Busiest stacks of ${sample.name} (${sample.pid}); the full sample is ${sample.path}`,
        sample.stacks
      )
    )
  ].join("\n\n")
  writeFileSync(join(diagnostics, "summary.txt"), `${summary}\n`)
  writeFileSync(
    join(diagnostics, "processes.txt"),
    await capture("ps", ["-A", "-ww", "-o", processColumns])
  )
  writeFileSync(join(diagnostics, `lsof-${pid}.txt`), await capture("lsof", ["-p", String(pid)]))
  console.error(`\n${summary}\n\nAll diagnostics are in ${diagnostics}`)
}

async function stopStalled(stall) {
  try {
    await reportStall(stall)
  } finally {
    await stopProcessTree(stall.pid, { graceMs: 0, forceMs: exitLimitMs }).catch((cause) => {
      throw new Error(`${stall.command} stalled and could not be stopped`, { cause })
    })
  }
}

export function processTree(root) {
  const all = processList()
  const children = Map.groupBy(all, (entry) => entry.parent)
  const tree = all.filter((entry) => entry.pid === root)
  for (let index = 0; index < tree.length; index += 1) {
    tree.push(...(children.get(tree[index].pid) ?? []))
  }
  return tree
}

function outputWatch(quietLimit) {
  let lastOutput = Date.now()
  let stalled = false
  return {
    forward: (stream, chunk) => {
      lastOutput = Date.now()
      stream.write(chunk)
    },
    quietMs: () => Date.now() - lastOutput,
    claimStall: () => {
      if (stalled || Date.now() - lastOutput < quietLimit) return false
      stalled = true
      return true
    },
    stalled: () => stalled
  }
}

const topOfStackHeading = "Sort by top of stack"
const binaryImagesHeading = "Binary Images:"
const processColumns = "pid,ppid,pgid,stat,wchan,%cpu,rss,etime,command"
const processTreeTitle =
  "Process tree (stat Z = exited but never collected, U = waiting on I/O, S = sleeping, R = running)"
const launchdHelperNames = new Set(["ibtoold"])

function processList() {
  return execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,stat=,comm="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, parent, stat, command]) => ({
      pid: Number(pid),
      parent: Number(parent),
      stat,
      name: basename(command)
    }))
}

function liveProcesses(processes) {
  return processes.filter((entry) => !entry.stat.startsWith("Z")).slice(0, sampledProcessLimit)
}

function launchdHelpers() {
  return processList().filter((entry) => launchdHelperNames.has(entry.name))
}

function processTable(processes) {
  if (processes.length === 0) return "none"
  const pids = processes.map((entry) => entry.pid).join(",")
  return capture("ps", ["-ww", "-o", processColumns, "-p", pids])
}

async function sampleAll(processes, diagnostics, sampleSeconds) {
  return Promise.all(
    processes.map(async ({ pid, name }) => {
      const path = join(diagnostics, `sample-${pid}-${name}.txt`)
      await capture("sample", [String(pid), String(sampleSeconds), "-mayDie", "-file", path])
      return { pid, name, path, stacks: topOfStack(path) }
    })
  )
}

function topOfStack(path) {
  try {
    const report = readFileSync(path, "utf8")
    const start = report.indexOf(topOfStackHeading)
    if (start === -1) return "no samples"
    return report.slice(start, report.indexOf(binaryImagesHeading, start)).trim()
  } catch {
    return "sample failed"
  }
}

async function lockHolders(lockFiles) {
  const holders = await Promise.all(
    lockFiles.map(async (file) => {
      if (!existsSync(file)) return `${file}: no lock file`
      const recorded = readFileSync(file, "utf8").trim()
      return `${file}: records pid ${recorded}\n${await capture("lsof", [file])}`
    })
  )
  return holders.join("\n")
}

async function machineState() {
  const parts = await Promise.all([
    capture("uptime", []),
    capture("sysctl", ["kern.memorystatus_level", "vm.swapusage"]),
    capture("python3", ["-c", pipeCapacityProbe]).then((bytes) => `pipe capacity: ${bytes}`)
  ])
  return parts.join("\n")
}

async function capture(command, args) {
  try {
    const { stdout, stderr } = await promisify(execFile)(command, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: captureTimeoutMs
    })
    return `${stdout}${stderr}`.trim()
  } catch (error) {
    return `${command} failed: ${error.stdout ?? ""}${error.stderr ?? error.message}`.trim()
  }
}

function section(title, body) {
  return `== ${title}\n${body}`
}
