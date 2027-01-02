import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

const WORKFLOWS = ["build", "_build-macos", "_build-ios", "ci", "release-alpha", "_test-chrome"]
const MOST_MINUTES = 90
const NETWORK =
  /uses: (?:actions|oven-sh|Swatinem|\.\/\.github\/actions)\/|\b(?:curl|gh) |(?:bun|npm) install|notarize-macos-app|publish-(?:ios-testflight|update-artifacts)|sentry\/cli|downloadComponent/
const COVERED_BY_JOB = /build-(?:macos-app|server-archive|server-runtime)|check\.mjs|build:windows/

const jobsOf = (name) => {
  const text = readFileSync(
    join(import.meta.dirname, `../../.github/workflows/${name}.yml`),
    "utf8"
  )
  return text
    .split("\njobs:\n")[1]
    .split(/\n(?= {2}[\w-]+:\n)/)
    .map((block) => {
      const [settings, ...steps] = block.split(/\n(?= {6}- )/)
      return { name: `${name}: ${/[\w-]+/.exec(settings)[0]}`, settings, steps }
    })
}
const limitIn = (text) => Number(/^ {4,8}timeout-minutes: (\d+)$/m.exec(text)?.[1])
const jobs = WORKFLOWS.flatMap(jobsOf).filter(({ settings }) => !/^ {4}uses:/m.test(settings))

test("no job of Build or the Alpha can block for hours", () => {
  assert.ok(jobs.length > 15)
  for (const { name, settings } of jobs) assert.ok(limitIn(settings) <= MOST_MINUTES, name)
})

test("no step of theirs waits for a network longer than it should", () => {
  for (const { name, settings, steps } of jobs)
    for (const step of steps.filter((each) => NETWORK.test(each) && !COVERED_BY_JOB.test(each)))
      assert.ok(limitIn(step) < limitIn(settings), `${name}: ${step.trim().split("\n")[0]}`)
})

test("the Mac app is uploaded once more when the first try fails", () => {
  const steps = jobs.find(({ name }) => name === "_build-macos: build").steps
  const uploads = steps.filter((step) => step.includes("name: codevisor-macos\n"))
  assert.equal(uploads.length, 2)
  assert.match(uploads[0], /id: upload\n {8}timeout-minutes: 5\n {8}continue-on-error: true/)
  assert.match(uploads[1], /steps\.upload\.outcome == 'failure'/)
  assert.match(uploads[1], /overwrite: true/)
})

const conditionOf = (name) =>
  jobs
    .find((job) => job.name === `release-alpha: ${name}`)
    .settings.split(/\n {4}if: /)[1]
    .split(/\n {4}\w/)[0]

test("an Alpha stops as a whole when a part of it fails", () => {
  const publish = conditionOf("publish")
  assert.match(publish, /!failure\(\) && !cancelled\(\)/)
  for (const part of ["notarize", "linux-app"])
    assert.ok(publish.includes(`needs.${part}.result == 'success'`), part)
  assert.ok(!publish.includes("needs.notarize.result == 'skipped'"))
  assert.match(conditionOf("testflight"), /!failure\(\) && !cancelled\(\)/)
})
