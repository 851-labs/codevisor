import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"

const runner = resolve(import.meta.dirname, "../packages/blood/scripts/test-groups.mjs")
const compiler = `#!${process.execPath}
const { appendFileSync, readdirSync, readFileSync } = require("node:fs")
const words = process.argv.slice(2)
const files = words.filter((word) => word.endsWith(".blood"))
const folders = words.filter((word) => word.includes("/") && !word.endsWith(".blood"))
const lines = folders.flatMap((folder) =>
  readdirSync(folder).flatMap((name) => readFileSync(folder + "/" + name, "utf8").split("\\n"))
)
const isWanted = (line) => line.includes('test "') && !(words.includes("live") && line.includes('"live"'))
const picked = files.length || lines.filter(isWanted).length
appendFileSync("runs", files.map((file) => file.split("/").at(-1)).join(" ") + "\\n")
const failed = "some.bad (depth 0, Direct) native\\n  fail cases=1: 100% wrong\\n\\n  rerun: blood test some.bad"
const finish = () => {
  const isBad = process.env.FAILS === "1" || files.some((file) => file.includes("bad"))
  if (!isBad) return console.log("ok listed=0 picked=" + picked + " passed=" + picked + " failed=0")

  console.error(process.env.REFUSES ?? failed)
  console.error("listed=0 picked=" + picked + " passed=0 failed=1")
  process.exitCode = 1
}
if (process.env.STOPS) {
  process.kill(process.ppid, "SIGTERM")
  setTimeout(finish, 30_000)
} else if (process.env.GROWS && files.length > 1) {
  globalThis.kept = Buffer.alloc(700 * 1024 * 1024, 1)
  setTimeout(finish, 30_000)
} else finish()
`

function testFolder(t, files, env = {}, places = ["packages/blood/some"]) {
  const root = mkdtempSync(join(tmpdir(), "blood-test-groups-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, "packages/blood/some")
  mkdirSync(folder, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text)
  writeFileSync(join(root, "blood"), compiler)
  chmodSync(join(root, "blood"), 0o755)
  const words = [join(root, "blood"), "own", ...places, "--skip-tag", "live"]
  const result = spawnSync(process.execPath, [runner, ...words], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "false", ...env }
  })
  return { ...result, runs: readFileSync(join(root, "runs"), "utf8").trim().split("\n") }
}

const tests = (count, attributes = "") =>
  `namespace some\n${`${attributes}test "a" {}\n`.repeat(count)}`

test("a small package runs as it was asked for", (t) => {
  const { status, runs } = testFolder(t, { "a_tests.blood": tests(3) })

  assert.equal(status, 0)
  assert.equal(runs.length, 1)
})

test("many tests run in groups, all of them also after one has failed", (t) => {
  const files = {
    "a_tests.blood": tests(150),
    "bad_tests.blood": tests(150),
    "c_tests.blood": tests(150),
    "live_tests.blood": tests(150, '@tag("live") ')
  }
  const { status, runs, stdout } = testFolder(t, files)

  assert.deepEqual(runs, ["a_tests.blood", "bad_tests.blood", "c_tests.blood"])
  assert.equal(status, 1)
  assert.match(
    stdout,
    /^ {2}rerun: blood test some.bad\nFAILED 3 groups listed=0 picked=3 passed=2 failed=1$/m
  )
})

const live = (count) => tests(count, '@tag("live") ')
const endOf = ({ stderr }) => stderr.trimEnd().split("\n")

test("a green run says how many live tests of its files were left out", (t) => {
  const two = testFolder(t, { "a_tests.blood": tests(3), "live_tests.blood": live(2) })
  const one = testFolder(t, { "a_tests.blood": tests(3), "live_tests.blood": live(1) })
  const none = testFolder(t, { "a_tests.blood": tests(3) })
  const groups = { "a_tests.blood": tests(150), "b_tests.blood": tests(150) }
  const large = testFolder(t, { ...groups, "live_tests.blood": live(2) })

  const words = "test: 2 live tests were left out. --live runs those, and --all both."
  assert.deepEqual([two.status, one.status, none.status, large.status], [0, 0, 0, 0])
  assert.deepEqual(endOf(two), [words])
  assert.deepEqual(endOf(one), ["test: 1 live test was left out. --live runs it, and --all both."])
  assert.deepEqual(endOf(none), [""])
  assert.deepEqual(endOf(large), [words])
})

test("a run of named files in which no test ran fails", (t) => {
  const files = { "live_tests.blood": live(4) }
  const { status, ...result } = testFolder(t, files)

  assert.equal(status, 2)
  assert.deepEqual(endOf(result), [
    "test: no test ran",
    "test: 4 live tests were left out. --live runs those, and --all both."
  ])
  assert.equal(testFolder(t, files, { BLOOD_TEST_MAY_RUN_NONE: "1" }).status, 0)
})

test("a named file whose tests were all left out is named, also when others ran", (t) => {
  const files = { "a_tests.blood": tests(3), "live_tests.blood": live(2) }
  const places = ["packages/blood/some/a_tests.blood", "packages/blood/some/live_tests.blood"]
  const { status, ...result } = testFolder(t, files, {}, places)

  assert.equal(status, 0)
  assert.deepEqual(endOf(result), [
    "test: no test of packages/blood/some/live_tests.blood ran",
    "test: 2 live tests were left out. --live runs those, and --all both."
  ])
})

test("GitHub hears of the tests that were left out", (t) => {
  const github = { GITHUB_ACTIONS: "true" }
  const { stdout } = testFolder(t, { "live_tests.blood": live(4) }, github)

  const told = "no test ran%0A4 live tests were left out. --live runs those, and --all both."
  assert.equal(stdout.trimEnd().split("\n").at(-1), `::warning title=Tests left out::${told}`)
})

test("GitHub gets the names of failed tests before the other jobs are done", (t) => {
  const small = { "a_tests.blood": tests(3) }
  const large = { "a_tests.blood": tests(150), "bad_tests.blood": tests(150) }
  const github = { GITHUB_ACTIONS: "true" }
  const lastLine = (files, env) => testFolder(t, files, env).stdout.trimEnd().split("\n").at(-1)
  const told = "::error title=Failed tests::1 failed:%0Asome.bad: 100%25 wrong"

  assert.equal(lastLine(small, { ...github, FAILS: "1" }), told)
  assert.equal(lastLine(large, github), told)
  assert.match(lastLine(small, github), /^ok /)
  assert.match(lastLine(large, {}), /^FAILED /)
})

test("GitHub gets the cause when tests couldn't be built", (t) => {
  const refusals = [
    "refused some.first: [lower] rejected emit: cc exit 1: In file included from a.c:1:",
    "a.h:2:10: fatal error: 'curl/curl.h' file not found",
    "1 error generated.",
    "refused some.second: same as above",
    "refused some.third: [check] rejected untyped_literal"
  ]
  const env = { GITHUB_ACTIONS: "true", FAILS: "1", REFUSES: refusals.join("\r\n") }
  const { stdout } = testFolder(t, { "a_tests.blood": tests(3) }, env)

  const first =
    "some.first and 1 more couldn't run: a.h:2:10: fatal error: 'curl/curl.h' file not found"
  const third = "some.third couldn't run: [check] rejected untyped_literal"
  assert.equal(
    stdout.trimEnd().split("\n").at(-1),
    `::error title=Failed tests::2 failed:%0A${first}%0A${third}`
  )
})

test("a stopped run starts no other group", { skip: process.platform === "win32" }, (t) => {
  const files = { "a_tests.blood": tests(150), "b_tests.blood": tests(150) }
  const { signal, runs } = testFolder(t, files, { STOPS: "1" })

  assert.equal(signal, "SIGTERM")
  assert.deepEqual(runs, ["a_tests.blood"])
})

test(
  "a group that takes too much memory is stopped and split",
  { skip: process.platform === "win32" },
  (t) => {
    const files = {
      "a_tests.blood": tests(150),
      "b_tests.blood": tests(20),
      "c_tests.blood": tests(150)
    }
    const { status, runs } = testFolder(t, files, { GROWS: "1", BLOOD_TEST_GIGABYTES: "0.4" })

    assert.equal(status, 0)
    assert.deepEqual(runs, [
      "a_tests.blood b_tests.blood",
      "a_tests.blood",
      "b_tests.blood",
      "c_tests.blood"
    ])
  }
)
