import { execFileSync, spawn } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { totalmem } from "node:os"
import { dirname, join } from "node:path"
import { annotationOf, noticeOf } from "./test-failures.mjs"

const GIGABYTE = 1024 ** 3
const MOST_GIGABYTES = Number(process.env.BLOOD_TEST_GIGABYTES ?? Math.min(12, (totalmem() / GIGABYTE) * 0.7))
const WHOLE_CLIENT_GIGABYTES = 14
const ALONE_GIGABYTES = Math.max(MOST_GIGABYTES * 1.5, WHOLE_CLIENT_GIGABYTES)
const IS_WINDOWS = process.platform === "win32"
const MOST_TESTS = IS_WINDOWS ? 100 : 200
const MOST_BYTES = (IS_WINDOWS ? 128 : 160) * 1024
const LOOK_EVERY_MS = 4000
const TEST = /^[ \t]*((?:@.*\)\s+)?)test\s+"/gm
const SCRIPTS = import.meta.dirname
const IS_ON_GITHUB = process.env.GITHUB_ACTIONS === "true"
const MAY_RUN_NONE = process.env.BLOOD_TEST_MAY_RUN_NONE === "1"
const NAMING = ["-k", "--exact"]
const WITH_VALUE = new Set([...NAMING, "--tag", "--skip-tag", "--trace", "--replay", "--engine", "--timeout", "--seed", "--seeds", "--fuzz", "--trials", "--shrink-probes", "--slowest", "--slot", "--db"])

const [blood, reach, ...given] = process.argv.slice(2)
const paths = given.filter((word) => /^\.?\/?(apps\/client|packages\/blood)(\/|$)/.test(word) && existsSync(word))
const options = given.filter((word) => !paths.includes(word))
const isSelected = selectionOf(options)
const isNamed = paths.length > 0 || options.some((word, at) => NAMING.includes(word) || isName(word, options[at - 1]))
let stoppedBy
process.exitCode = await runAll()
if (stoppedBy !== undefined) process.kill(process.pid, stoppedBy)

async function runAll() {
  const files = filesWithTests(paths)
  const all = groupsOf(files.filter((file) => file.tests.some(isSelected)))
  if (all.length < 2) {
    const only = await run(paths, MOST_GIGABYTES)
    if (!only.wasTooLarge) {
      const totals = new Map()
      addTotals(totals, only.output)
      annotate(only.status === 0 ? [] : [{ names: paths, output: only.output }])
      return closing(only.status, totals, files)
    }
    if (all.length === 0 || all[0].length === 1) return tooLarge(paths)
    all.splice(0, 1, ...halves(all[0]))
  }
  return runGroups(all, files)
}

function closing(status, totals, files) {
  const leftOut = liveLeftOut(files)
  const ranNone = isNamed && status === 0 && totals.get("listed") === 0 && ["passed", "failed", "refused"].every((name) => !totals.get(name))
  const isEmpty = ranNone && !MAY_RUN_NONE
  const silent = paths.filter((path) => isSilent(files, path))
  const nothing = isEmpty ? ["no test ran"] : silent.map((path) => `no test of ${path} ran`)
  const words = [...nothing, ...leftOutWords(leftOut, isEmpty)]
  for (const line of words) console.error(`test: ${line}`)
  if (IS_ON_GITHUB && words.length > 0) console.log(noticeOf(words))
  return isEmpty ? 2 : status
}

function leftOutWords(count, ranNone) {
  const choice = "--live runs those, and --all both."
  if (count === 1) return ["1 live test was left out. --live runs it, and --all both."]
  if (count > 1) return [`${count} live tests were left out. ${choice}`]
  return ranNone && valuesOf(options, "--skip-tag").includes("live") ? [`Live tests were left out. ${choice}`] : []
}

function isSilent(files, path) {
  const inside = files.filter((file) => file.path === path || file.path.startsWith(`${path.replace(/\/$/, "")}/`))
  return liveLeftOut(inside) > 0 && !inside.some((file) => file.tests.some(isSelected))
}

function liveLeftOut(files) {
  const unwanted = valuesOf(options, "--skip-tag")
  if (!unwanted.includes("live") || options.some((word) => NAMING.includes(word))) return 0

  const others = unwanted.filter((tag) => tag !== "live")
  const isOnlyLive = (tags) => tags.includes("live") && !others.some((tag) => tags.includes(tag))
  return files.flatMap((file) => file.tests).filter(isOnlyLive).length
}

function isName(word, before) {
  return !word.startsWith("-") && !WITH_VALUE.has(before)
}

async function runGroups(ahead, files) {
  const totals = new Map()
  const reruns = []
  const failed = []
  let status = 0
  let done = 0
  while (ahead.length > 0 && stoppedBy === undefined) {
    const group = ahead.shift()
    const names = group.map((file) => file.path)
    console.log(`Group ${done + 1} of ${done + 1 + ahead.length}: ${names.length} files`)
    const isAlone = group.length === 1
    const result = await run(names, isAlone ? ALONE_GIGABYTES : MOST_GIGABYTES)
    if (result.wasTooLarge && !isAlone) {
      ahead.unshift(...halves(group))
      continue
    }
    done += 1
    const exit = result.wasTooLarge ? tooLarge(names) : result.status
    status ||= exit
    if (exit !== 0) failed.push({ names, output: result.output })
    addTotals(totals, result.output)
    reruns.push(...result.output.split("\n").filter((line) => /^\s*rerun: /.test(line)))
    if (exit !== 0 && (options.includes("-x") || options.includes("--fail-fast"))) break
  }
  if (done > 1) for (const line of reruns) console.log(line)
  const sums = [...totals].map(([name, count]) => `${name}=${count}`).join(" ")
  console.log(`${status === 0 ? "ok" : "FAILED"} ${done} groups ${sums}`)
  annotate(failed)
  return closing(status, totals, files)
}

function annotate(failed) {
  if (IS_ON_GITHUB && failed.length > 0) console.log(annotationOf(failed))
}

function tooLarge(names) {
  console.error(`test: stopped, because it took too much memory: ${names.join(" ")}`)
  return 1
}

function run(names, mostGigabytes) {
  const words = [...names, ...options]
  const own = reach === "callers" || names.length === 0 ? [] : ownTests(words)
  const child = spawn(blood, ["test", ...words, ...own], {
    stdio: ["inherit", "pipe", "pipe"],
    windowsHide: true
  })
  const results = collected(child.stdout, process.stdout)
  const failures = collected(child.stderr, process.stderr)
  const pass = (signal) => {
    stoppedBy = signal
    child.kill(signal)
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, pass)
  let wasTooLarge = false
  const guard = setInterval(() => {
    const family = familyOf(child.pid)
    if (gigabytesOf(family) < mostGigabytes) return
    wasTooLarge = true
    clearInterval(guard)
    for (const pid of family.toReversed()) stop(pid)
  }, LOOK_EVERY_MS)
  return new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("close", (code) => {
      clearInterval(guard)
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(signal, pass)
      resolve({ status: code ?? 1, wasTooLarge, output: Buffer.concat([...results, ...failures]).toString() })
    })
  })
}

function collected(source, shown) {
  const chunks = []
  source.on("data", (chunk) => {
    chunks.push(chunk)
    shown.write(chunk)
  })
  return chunks
}

function ownTests(words) {
  return execFileSync("sh", [join(SCRIPTS, "own-tests.sh"), ...words], { encoding: "utf8" })
    .split(/\s+/)
    .filter(Boolean)
}

function stop(pid) {
  try {
    process.kill(pid, "SIGTERM")
  } catch {
    return
  }
}

function familyOf(pid) {
  if (IS_WINDOWS) return [pid]
  const children = Map.groupBy(
    linesOf("ps", ["-Ao", "pid=,ppid="]).map((line) => line.trim().split(/\s+/).map(Number)),
    ([, parent]) => parent
  )
  const family = [pid]
  for (const member of family) family.push(...(children.get(member) ?? []).map(([child]) => child))
  return family
}

function gigabytesOf(pids) {
  if (process.platform === "darwin") {
    const words = pids.flatMap((pid) => ["-p", String(pid)])
    const sizes = linesOf("footprint", ["-f", "bytes", ...words]).map((line) => /^\s*phys_footprint: (\d+)/.exec(line)?.[1])
    return sizes.reduce((sum, size) => sum + Number(size ?? 0), 0) / GIGABYTE
  }
  if (process.platform === "linux") return pids.reduce((sum, pid) => sum + kilobytesOnLinux(pid), 0) / 1024 ** 2
  return 0
}

function kilobytesOnLinux(pid) {
  try {
    const sizes = readFileSync(`/proc/${pid}/status`, "utf8").matchAll(/^(?:RssAnon|VmSwap):\s+(\d+)/gm)
    return [...sizes].reduce((sum, [, size]) => sum + Number(size), 0)
  } catch {
    return 0
  }
}

function linesOf(command, words) {
  try {
    return execFileSync(command, words, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n")
  } catch {
    return []
  }
}

function filesWithTests(places) {
  const names = places.flatMap((place) =>
    statSync(place).isDirectory()
      ? readdirSync(place, { recursive: true }).map((name) => `${place.replace(/\/$/, "")}/${name.replaceAll("\\", "/")}`)
      : [place]
  )
  return [...new Set(names)]
    .filter((name) => name.endsWith(".blood"))
    .toSorted((one, other) => dirname(one).localeCompare(dirname(other)) || one.localeCompare(other))
    .map((path) => {
      const source = readFileSync(path, "utf8")
      return { path, bytes: source.length, tests: [...source.matchAll(TEST)].map((match) => tagsIn(match[1])) }
    })
    .filter((file) => file.tests.length > 0)
}

function tagsIn(attributes) {
  return [...attributes.matchAll(/@tag\(([^)]*)\)/g)].flatMap((match) => listed(match[1].replaceAll('"', "")))
}

function selectionOf(words) {
  const wanted = valuesOf(words, "--tag")
  const unwanted = valuesOf(words, "--skip-tag")
  return (tags) => wanted.every((tag) => tags.includes(tag)) && !unwanted.some((tag) => tags.includes(tag))
}

function valuesOf(words, name) {
  return words.flatMap((word, at) => {
    if (word.startsWith(`${name}=`)) return listed(word.slice(name.length + 1))
    return words[at - 1] === name ? listed(word) : []
  })
}

function listed(text) {
  return text.split(",").map((part) => part.trim())
}

function groupsOf(tested) {
  const groups = []
  for (const file of tested) {
    const last = groups.at(-1)
    if (last === undefined || isTooMuch([...last, file])) groups.push([file])
    else last.push(file)
  }
  return groups
}

function isTooMuch(group) {
  const tests = group.reduce((sum, file) => sum + file.tests.length, 0)
  const bytes = group.reduce((sum, file) => sum + file.bytes, 0)
  return tests > MOST_TESTS || bytes > MOST_BYTES
}

function halves(group) {
  const middle = Math.ceil(group.length / 2)
  return [group.slice(0, middle), group.slice(middle)].filter((half) => half.length > 0)
}

function addTotals(totals, output) {
  const summary = output.split("\n").findLast((line) => line.includes("listed="))
  for (const [, name, count] of (summary ?? "").matchAll(/(\w+)=(\d+)/g)) totals.set(name, (totals.get(name) ?? 0) + Number(count))
}
