import assert from "node:assert/strict"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { after, before } from "node:test"

import { makeLocalFiles } from "@codevisor/files"

import { startBloodRunner } from "./blood-runner.mjs"
import { runnerPart } from "./runner-parts.mjs"

const { describeThrown, reviveThrown } = await runnerPart("thrown-errors")

const randomNames =
  /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|tmp_pack_\w+|(?<=codevisor-saved-work-)[^/\\]+/g

export const nothing = () => undefined
export const file =
  (name, content = name) =>
  (root) =>
    fs.writeFileSync(join(root, name), content)
export const folder = (name) => (root) => fs.mkdirSync(join(root, name), { recursive: true })
export const link = (to, name, type) => (root) => {
  const source = join(root, to)
  const target = join(root, name)
  if (process.platform !== "win32") return fs.symlinkSync(source, target, type)
  if (fs.statSync(source, { throwIfNoEntry: false })?.isFile()) return fs.linkSync(source, target)
  return fs.symlinkSync(source, target, "junction")
}
export const hardLink = (to, name) => (root) => fs.linkSync(join(root, to), join(root, name))
export const mode = (name, bits) => (root) => fs.chmodSync(join(root, name), bits)
export const timed = (name) => (root) =>
  fs.utimesSync(join(root, name), 1_700_000_000.123, 1_700_000_000.456)
export const all =
  (...steps) =>
  (root) => {
    for (const step of steps) step(root)
  }

const acrossTheWire = (cause) => reviveThrown(describeThrown(cause))

const replaceRoot = (text, root) =>
  text
    .replaceAll(JSON.stringify(root).slice(1, -1), "<root>")
    .replaceAll(root, "<root>")
    .replaceAll(root.replaceAll("\\", "/"), "<root>")

const normalizer = (root) => {
  const full = process.platform === "win32" ? fs.realpathSync.native(root) : root
  return (text) => {
    const replaced = replaceRoot(text, root)
    return full === root ? replaced : replaceRoot(replaced, full)
  }
}

const outcomeOf = async (work, root, withoutRoot) => {
  const outcome = await work.then(
    (value) => ({ value }),
    (thrown) => {
      const cause = acrossTheWire(thrown)
      return { failure: { ...Object.fromEntries(Object.entries(cause)), stack: undefined } }
    }
  )
  return JSON.parse(
    withoutRoot(JSON.stringify(outcome))
      .replaceAll(basename(root), "<case>")
      .replace(randomNames, "<random>")
  )
}

const contentOf = (path, withoutRoot) =>
  withoutRoot(fs.readFileSync(path, "latin1")).replace(randomNames, "<random>").slice(0, 400)

const treeOf = (root, withoutRoot) =>
  fs
    .readdirSync(root, { recursive: true })
    .filter((path) => basename(path) !== "index")
    .toSorted((left, right) => left.localeCompare(right))
    .map((path) => {
      const info = fs.lstatSync(join(root, path))
      return [
        path.replace(randomNames, "<random>"),
        info.mode,
        info.isFile() ? contentOf(join(root, path), withoutRoot) : null
      ]
    })

const WITHOUT_UPKEEP = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0"
}

const localFiles = () => makeLocalFiles({ previewCache: tmpdir() })

export const startComparing = (service = "files", inNode = localFiles) => {
  const started = {}
  const ceiling = process.env.GIT_CEILING_DIRECTORIES
  let cases = 0

  before(async () => {
    Object.assign(process.env, WITHOUT_UPKEEP)
    process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = "1700000000 +0000"
    started.base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "blood-files-")))
    process.env.GIT_CEILING_DIRECTORIES = fs.realpathSync.native(started.base)
    started.runner = startBloodRunner(join(started.base, "data"))
    await started.runner.started
  })
  after(async () => {
    if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
    else process.env.GIT_CEILING_DIRECTORIES = ceiling
    started.runner.close()
    await started.runner.process.exited
    await fs.promises.rm(started.base, {
      recursive: true,
      force: true,
      maxRetries: 12,
      retryDelay: 100
    })
  })

  const same = async (prepare, act) => {
    cases += 1
    const number = cases
    const results = []
    const sides = {
      node: inNode(),
      blood: started.runner[service]
    }
    for (const [name, files] of Object.entries(sides)) {
      const root = join(started.base, `${number}-${name}`)
      fs.mkdirSync(root)
      prepare(root)
      const withoutRoot = normalizer(root)
      const outcome = await outcomeOf(act(files, root), root, withoutRoot)
      results.push({ outcome, tree: treeOf(root, withoutRoot) })
    }
    const [expected, actual] = results
    assert.deepEqual(actual, expected)
    return expected.outcome
  }
  return { same, started }
}
