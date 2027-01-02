import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { crc32 } from "node:zlib"

const FOLDERS = ["apps/client", "packages/blood"]
const PARTS = Number(process.env.CLIENT_TEST_PARTS ?? 8)
const SYSTEM = process.env.CLIENT_SYSTEM ?? "mac"
const FEW_TESTS = 350
const MOST_TESTS_TOGETHER = 300
const CLIENT_PARTS = 2
const IS_LIVE_ONLY = process.env.CLIENT_TESTS === "live"
const RED_TESTS = (process.env.RED_TESTS ?? "").split("\n").filter(Boolean)
const TEST = /^ *(?:@.*\) *)?test "/gm
const LIVE_TEST = /^ *@.*tag\("live"\).*\btest "([^"]*)/gm
const CHANGES_EVERYTHING = [
  /^workspace\.blood$/,
  /^package\.lock$/,
  /^packages\/blood\/scripts\/(compiler\.sh|own-tests\.sh|test\.sh|test-groups\.mjs)$/,
  /^packages\/devtools\/src\/blood-(artifact|release)\.ts$/
]
const DIFFERS_BY_SYSTEM = [
  new RegExp(`/${SYSTEM}/`),
  /^packages\/blood\/(text|text_rules|ui\/slab|ui\/text)\/.*(?<!_tests\.blood)$/,
  /^packages\/blood\/ui\/(paint_text|style|view)\.blood$/
]
const COMPILER = "scripts/blood.lock.json"
const MOST_GIT_OUTPUT = 64 * 1024 * 1024
const CHANGES_NO_TEST = [
  /\.md$/,
  /^apps\/client\/(pictures|speed)\//,
  /^packages\/blood\/scripts\//,
  new RegExp(`/(${["mac", "linux", "windows"].filter((name) => name !== SYSTEM).join("|")})/.*(?<!\\.blood)$`)
]

const files = FOLDERS.flatMap((folder) =>
  readdirSync(folder, { recursive: true }).map((path) => `${folder}/${String(path).replaceAll("\\", "/")}`)
).filter((file) => file.endsWith(".blood"))
const packages = readPackages()
const [want = ""] = process.argv.slice(2)

if (want === "differs") console.log(differsHere())
else if (want === "parts") console.log(JSON.stringify([...new Set(chosenTests().map((test) => test.part))].toSorted((one, other) => one.localeCompare(other))))
else for (const test of chosenTests()) if (test.part === want) console.log(test.file)

function readPackages() {
  const found = new Map()
  for (const file of files.filter((path) => path.endsWith("/package.blood"))) {
    const [name, ...needs] = [...readFileSync(file, "utf8").matchAll(/\bname: "([^"]+)"/g)].map((match) => match[1])
    found.set(dirname(file), { name, needs })
  }
  return found
}

function chosenTests() {
  const affected = affectedPackages()
  if (!IS_LIVE_ONLY) return inParts(testsIn(files, TEST, affected), "test", PARTS)
  const live = inParts(testsIn(files, LIVE_TEST, affected), "test", PARTS)
  const red = redPackages(RED_TESTS.filter((test) => !isLive(test)))
  if (red.size === 0) return live
  const again = testsIn(files, TEST, red.has(undefined) ? undefined : red)
  return [...live, ...inParts(again, "client", CLIENT_PARTS)]
}

function testsIn(places, kind, affected) {
  return places
    .map((file) => ({ file, count: readFileSync(file, "utf8").match(kind)?.length ?? 0 }))
    .filter((test) => test.count > 0 && (affected === undefined || affected.has(packageOf(test.file))))
}

function inParts(tests, name, parts) {
  const isFew = process.env.BASE_COMMIT && tests.reduce((sum, test) => sum + test.count, 0) <= FEW_TESTS
  return tests.map(({ file }) => ({ file, part: isFew ? `${name}-few` : `${name}-${(crc32(togetherWith(file, tests)) % parts) + 1}` }))
}

function isLive(failure) {
  return files.some((file) => [...readFileSync(file, "utf8").matchAll(LIVE_TEST)].some(([, name]) => failure.includes(`.${name}: `)))
}

function redPackages(tests = RED_TESTS) {
  const names = [...packages.values()].map(({ name }) => name).toSorted((one, other) => other.length - one.length)
  return new Set(tests.map((test) => names.find((name) => test.startsWith(`${name}.`))))
}

function differsHere() {
  if (RED_TESTS.length > 0) return true
  const changed = changedFiles()
  return changed === undefined || changed.some((file) => isIn(file) && DIFFERS_BY_SYSTEM.some((rule) => rule.test(file)))
}

function togetherWith(file, tests) {
  const name = packageOf(file)
  const count = tests.reduce((sum, test) => sum + (packageOf(test.file) === name ? test.count : 0), 0)
  return count > MOST_TESTS_TOGETHER ? file : name
}

function affectedPackages() {
  const changed = changedFiles()
  const red = redPackages()
  if (changed === undefined || red.has(undefined)) return undefined
  const affected = new Set(red)
  const ahead = []
  for (const file of changed.filter((path) => isIn(path) && !CHANGES_NO_TEST.some((rule) => rule.test(path)))) {
    const name = packageOf(file)
    affected.add(name)
    if (!file.endsWith("_tests.blood")) ahead.push(name)
  }
  const seen = new Set(ahead)
  while (ahead.length > 0) {
    const name = ahead.pop()
    affected.add(name)
    for (const user of packages.values()) {
      if (!user.needs.includes(name) || seen.has(user.name)) continue
      seen.add(user.name)
      ahead.push(user.name)
    }
  }
  return affected
}

function changedFiles() {
  const base = process.env.BASE_COMMIT
  if (!base || compilerAt(base) !== compilerAt("HEAD")) return undefined
  const changed = git("diff", "--name-only", "--no-renames", base, "HEAD").split("\n").filter(Boolean)
  return changed.some((file) => CHANGES_EVERYTHING.some((rule) => rule.test(file))) ? undefined : changed
}

function compilerAt(commit) {
  return JSON.parse(git("show", `${commit}:${COMPILER}`)).client
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: MOST_GIT_OUTPUT })
}

function isIn(file) {
  return FOLDERS.some((folder) => file.startsWith(`${folder}/`))
}

function packageOf(file) {
  for (let folder = dirname(file); folder !== "."; folder = dirname(folder)) {
    const found = packages.get(folder)
    if (found !== undefined) return found.name
  }
  return file
}
