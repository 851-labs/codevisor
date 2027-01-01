import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { crc32 } from "node:zlib"

const FOLDERS = ["apps/client", "packages/blood"]
const PARTS = 8
const FEW_TESTS = 350
const TEST = /^ *(?:@.*\) *)?test "/gm
const CHANGES_EVERYTHING = [
  /^b$/,
  /^workspace\.blood$/,
  /^package\.lock$/,
  /^packages\/blood\/scripts\/(ci-tests\.mjs|ci\.sh|compiler\.sh|own-tests\.sh|test\.sh|test-groups\.mjs)$/,
  /^packages\/devtools\/src\/blood-(artifact|release)\.ts$/,
  /^\.github\/(actions\/check-client-blood\/|workflows\/_?check-client-blood-mac)/
]
const COMPILER = "scripts/blood.lock.json"
const MOST_GIT_OUTPUT = 64 * 1024 * 1024
const CHANGES_NO_TEST = [
  /\.md$/,
  /^apps\/client\/(pictures|speed)\//,
  /^packages\/blood\/scripts\//,
  /\/(linux|windows)\/.*(?<!\.blood)$/
]

const files = FOLDERS.flatMap((folder) =>
  readdirSync(folder, { recursive: true }).map((path) => `${folder}/${String(path).replaceAll("\\", "/")}`)
).filter((file) => file.endsWith(".blood"))
const packages = readPackages()
const [want = ""] = process.argv.slice(2)

if (want === "parts") console.log(JSON.stringify([...new Set(chosenTests().map((test) => test.part))].toSorted()))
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
  const tests = files
    .map((file) => ({ file, count: readFileSync(file, "utf8").match(TEST)?.length ?? 0 }))
    .filter((test) => test.count > 0 && (affected === undefined || affected.has(packageOf(test.file))))
  const isFew = affected !== undefined && tests.reduce((sum, test) => sum + test.count, 0) <= FEW_TESTS
  return tests.map(({ file }) => ({ file, part: isFew ? "test-few" : `test-${(crc32(file) % PARTS) + 1}` }))
}

function affectedPackages() {
  const base = process.env.BASE_COMMIT
  if (!base || compilerAt(base) !== compilerAt("HEAD")) return undefined
  const changed = git("diff", "--name-only", "--no-renames", base, "HEAD").split("\n").filter(Boolean)
  if (changed.some((file) => CHANGES_EVERYTHING.some((rule) => rule.test(file)))) return undefined
  const affected = new Set()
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
