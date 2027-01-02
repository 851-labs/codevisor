import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { relativeImports } from "../check-plan.mjs"
import {
  alphaPaths,
  buildPaths,
  changesAlpha,
  changesApp,
  mergesOf,
  startsBuild
} from "./release-paths.mjs"

const root = join(import.meta.dirname, "../..")
const git = (...words) =>
  execFileSync("git", words, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
const files = git("ls-files").split("\n").filter(Boolean)
const read = (file) => readFileSync(join(root, file), "utf8")
const isTest = (file) => /\.test\.\w+$|\/tests?\//.test(file)
const isScript = (file) => /\.(?:[mc]?[jt]s|[jt]sx)$/.test(file)

const kinds = [
  { name: "Build", counts: startsBuild, patterns: buildPaths },
  { name: "the Alpha", counts: changesAlpha, patterns: alphaPaths }
]
const isBuildFile = (file) =>
  /^scripts\/release\/.*\.(?:sh|ps1)$/.test(file) ||
  /^\.github\/workflows\/(?:build|ci|_build-\w+|_test-chrome)\.yml$/.test(file) ||
  /(?:Package\.swift|Cargo\.toml|project\.pbxproj|\.xcconfig)$/.test(file)
const withoutPaths = (text) => text.replace(/\n {4}paths:\n(?: {6}- .*\n)+/, "\n")
const bloodsOwn = (file) => file.startsWith("scripts/release/blood-app/")

test("shared code, scripts and workflows always start a Build", () => {
  for (const file of [
    "packages/api/src/index.ts",
    "packages/net/crates/codevisor-net/src/lib.rs",
    "packages/devtools/src/ship.ts",
    "packages/swift/Package.swift",
    "packages/model-viewer/src/main.ts",
    "apps/server/src/serve.ts",
    "scripts/check.mjs",
    "scripts/blood-queue.mjs",
    ".github/workflows/check-client-blood-mac.yml",
    "bun.lock",
    "package.json",
    "a-new-folder/file"
  ])
    assert.ok(startsBuild(file), file)
})

test("Blood, documents and pictures start none", () => {
  for (const file of [
    "apps/client/window/draw.blood",
    "apps/client/pictures/feed-dark.png",
    "apps/server-blood/boot/runtime.blood",
    "packages/blood/ui/mac/shell_mac.m",
    "docs/blood/ROADMAP.md",
    "AGENTS.md"
  ])
    assert.ok(!startsBuild(file) && !changesAlpha(file), file)
})

test("the Xcode projects use nothing that isn't known to change the app", () => {
  const projects = files.filter((file) =>
    /^(?:apps\/(?:macos|ios)\/.*project\.pbxproj|packages\/swift\/Package\.swift)$/.test(file)
  )
  const used = projects.flatMap((file) =>
    [...read(file).matchAll(/(?:\.\.\/)+((?:apps|packages)\/[\w-]+)/g)].map((match) => match[1])
  )
  assert.ok(used.length > 0)
  const onlyPrepares = "packages/devtools"
  const unknown = used.filter((folder) => folder !== onlyPrepares && !changesApp(`${folder}/file`))
  assert.deepEqual(unknown, [])
  for (const file of projects) assert.ok(!read(file).includes("CodevisorMacHost"), file)
})

for (const { name, counts, patterns } of kinds) {
  test(`no pattern for ${name} is about nothing`, () => {
    for (const pattern of patterns) {
      const places = git("ls-files", "--", `:(glob)${pattern.replace(/^!/, "")}`)
      assert.notEqual(places, "", pattern)
    }
  })

  test(`nothing that counts for ${name} imports what doesn't`, () => {
    const wrong = files
      .filter((file) => isScript(file) && counts(file) && !isTest(file) && !bloodsOwn(file))
      .flatMap((file) =>
        relativeImports(read(file))
          .map((path) => join(dirname(file), path))
          .filter((path) => files.includes(path) && !counts(path))
          .map((path) => `${file} imports ${path}`)
      )
    assert.deepEqual(wrong, [])
  })

  test(`no package that counts for ${name} depends on one that doesn't`, () => {
    const packages = new Map(
      files
        .filter((file) => /^(?:apps|packages|plugins)\/[^/]+\/package\.json$/.test(file))
        .map((file) => [JSON.parse(read(file)).name, { file, ...JSON.parse(read(file)) }])
    )
    const wrong = [...packages.values()]
      .filter(({ file }) => counts(file))
      .flatMap(({ name: user, dependencies = {}, optionalDependencies = {} }) =>
        Object.keys({ ...dependencies, ...optionalDependencies })
          .filter((used) => packages.has(used) && !counts(packages.get(used).file))
          .map((used) => `${user} depends on ${used}`)
      )
    assert.deepEqual(wrong, [])
  })

  test(`no link that counts for ${name} leads to what doesn't`, () => {
    const links = git("ls-files", "-s")
      .split("\n")
      .filter((line) => line.startsWith("120000 "))
      .map((line) => line.split("\t")[1])
      .filter(counts)
    const targets = links.map((link) => [link, join(dirname(link), git("show", `:${link}`))])
    const wrong = targets.filter(([, target]) => !counts(`${target}/file`) && !counts(target))
    assert.deepEqual(wrong, [])
  })

  test(`no build file that counts for ${name} names a folder that doesn't`, () => {
    const folders = patterns
      .filter((pattern) => /^!(?:apps|packages|scripts)\/[\w-]+\/\*\*$/.test(pattern))
      .map((pattern) => pattern.slice(1, -3))
    const named = files
      .filter((file) => isBuildFile(file) && counts(file))
      .flatMap((file) =>
        folders
          .filter((folder) => new RegExp(`${folder}(?![\\w-])`).test(withoutPaths(read(file))))
          .map((folder) => `${file} names ${folder}`)
      )
    const onlyForTheBloodServer = [
      "scripts/release/build-server-runtime.sh names apps/server-blood",
      "scripts/release/build-server-runtime.sh names apps/updater-blood"
    ]
    assert.deepEqual(named, onlyForTheBloodServer)
  })
}

test("Build makes no Blood server and no Blood updater", () => {
  for (const name of ["build", "ci", "_build-macos", "_build-ios"]) {
    const workflow = read(`.github/workflows/${name}.yml`)
    assert.doesNotMatch(workflow, /CODEVISOR_SERVER_LANGUAGE|CODEVISOR_UPDATE_GUARD/, name)
  }
})

test("merges are read with their files", () => {
  const log = "\u0001a\u00022027-01-01T00:00:00Z\u0002One\n\nb\nc\n\u0001d\u0002t\u0002Two\n"
  assert.deepEqual(mergesOf(log), [
    { commit: "a", time: "2027-01-01T00:00:00Z", title: "One", files: ["b", "c"] },
    { commit: "d", time: "t", title: "Two", files: [] }
  ])
})

test("the icons in design are made for Blood alone", () => {
  const maker = read("design/icons/build.ts")
  const folders = [...maker.matchAll(/"(?:\.\.\/)+((?:apps|packages)\/[\w-]+)"/g)].map(
    ([, name]) => name
  )
  assert.deepEqual(folders, ["packages/blood"])
  assert.ok(!changesAlpha("design/icons/symbols/devices.ts"))
})
