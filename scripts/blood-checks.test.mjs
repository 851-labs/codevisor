import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

const root = join(import.meta.dirname, "..")
const folder = join(root, ".github/workflows")
const goFirst = ["build.yml", "nightly.yml"]
const startedByHand = ["release-blood-mac.yml"]

const workflows = readdirSync(folder).map((name) => ({
  name,
  text: readFileSync(join(folder, name), "utf8")
}))
const usesMacOfGitHub = ({ text }) =>
  /\b(macos|xcode)-\d/.test(text.replaceAll(/^\s*key:.*$/gm, ""))
const waits = ({ text }) => text.includes("_wait-for-macs.yml")

test("no Blood check takes one of GitHub's Macs before Build has its own", () => {
  const impatient = workflows
    .filter((workflow) => usesMacOfGitHub(workflow) && !waits(workflow))
    .map(({ name }) => name)
  assert.deepEqual(impatient, [...goFirst, ...startedByHand].toSorted())
})

test("whoever waits for a Mac is counted by the others that wait", () => {
  const script = readFileSync(join(root, "scripts/blood-checks.sh"), "utf8")
  const counted = /workflows_with_macs="([^"]+)"/.exec(script)[1].split(/\s+/)
  const waiting = workflows.filter((workflow) => waits(workflow) && !workflow.name.startsWith("_"))
  for (const { name } of waiting) assert.ok(counted.includes(name.replace(".yml", "")), name)
})
