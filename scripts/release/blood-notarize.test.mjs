import assert from "node:assert/strict"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"

import { gatekeeperProblems } from "./blood-app/gatekeeper.mjs"
import { notarize } from "./blood-app/notarize.mjs"

const workflow = readFileSync(
  join(import.meta.dirname, "../../.github/workflows/notarize-client-blood.yml"),
  "utf8"
)
const keys = {
  APP_STORE_CONNECT_API_KEY_BASE64: Buffer.from("the key").toString("base64"),
  APP_STORE_CONNECT_API_KEY_ID: "ID",
  APP_STORE_CONNECT_ISSUER_ID: "issuer"
}

function withApple({ status, staplesAt = 1 }, act) {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-apple."))
  const calls = join(folder, "calls")
  const tries = join(folder, "tries")
  const script = `#!/bin/sh
echo "$*" >> "${calls}"
case "$1 $2" in
"notarytool submit") [ "$(cat "$5")" = "the key" ] || exit 9; echo '{"id":"one","status":"${status}"}' ;;
"notarytool log") echo '{"issues":["a bad part"]}' ;;
"stapler staple") echo x >> "${tries}"; [ "$(wc -l < "${tries}")" -ge ${staplesAt} ] ;;
esac
`
  writeFileSync(join(folder, "xcrun"), script)
  writeFileSync(join(folder, "ditto"), '#!/bin/sh\necho zip > "$5"\n')
  for (const name of ["xcrun", "ditto"]) chmodSync(join(folder, name), 0o755)
  const app = join(folder, "Codevisor.app")
  mkdirSync(app)
  const before = process.env.PATH
  process.env.PATH = `${folder}${delimiter}${before}`
  try {
    act(app)
  } finally {
    process.env.PATH = before
  }
  return readFileSync(calls, "utf8").trim().split("\n")
}

test("the app is sent, Apple's log is read, and the ticket is stapled when it arrives", () => {
  const calls = withApple({ status: "Accepted", staplesAt: 3 }, (app) =>
    notarize(app, { env: keys, pause: 1 })
  )
  const names = calls.map((call) => call.split(" ").slice(0, 2).join(" "))
  const staple = "stapler staple"
  assert.deepEqual(names, ["notarytool submit", "notarytool log", staple, staple, staple])
  const keyFile = /--key (\S+)/.exec(calls[0])[1]
  assert.equal(existsSync(keyFile), false)
})

test("an app that Apple refuses is never stapled", () => {
  const calls = withApple({ status: "Invalid" }, (app) =>
    assert.throws(() => notarize(app, { env: keys, pause: 1 }), /answered 'Invalid'/)
  )
  assert.ok(calls.every((call) => !call.startsWith("stapler")))
})

test("nothing is sent without the key", () => {
  assert.throws(() => notarize("Codevisor.app", { env: {} }), /APP_STORE_CONNECT_API_KEY_BASE64/)
})

const good = {
  status: "assessments enabled\n",
  assessment: "Codevisor.app: accepted\nsource=Notarized Developer ID\n",
  signer: "C4M7D4G7LG"
}

test("only a notarized app of ours passes, on a Mac that really checks", () => {
  const count = (change) => gatekeeperProblems({ ...good, ...change }).length
  assert.equal(count({}), 0)
  assert.equal(count({ status: "assessments disabled\n" }), 1)
  assert.equal(count({ assessment: `${good.assessment}override=security disabled\n` }), 1)
  const unknown = "Codevisor.app: rejected\nsource=Unnotarized Developer ID\n"
  assert.equal(count({ assessment: unknown }), 2)
  assert.equal(count({ signer: undefined }), 1)
})

test("the workflow starts only by hand, publishes nothing and keeps the app for a day", () => {
  const triggers = workflow.split("\non:\n")[1].split("\npermissions:\n")[0]
  assert.deepEqual(triggers.match(/^ {2}\w+:/gm), ["  workflow_dispatch:"])
  assert.doesNotMatch(workflow, /: write$/m)
  assert.doesNotMatch(workflow, /CLOUDFLARE|SPARKLE|HOMEBREW|gh release|publish-/)
  assert.match(workflow, /retention-days: 1\n/)
  const network = workflow
    .split(/\n(?= {6}- )/)
    .filter((step) => /uses: (actions|\.\/)|\bgh |notarize\.mjs/.test(step))
  assert.ok(network.length >= 8)
  for (const step of network.slice(1)) assert.match(step, /timeout-minutes: \d+/, step)
})

const WORKFLOWS = ["notarize-client-blood.yml", "release-blood-mac.yml", "release-blood.yml"]
const textOf = (name) =>
  readFileSync(join(import.meta.dirname, `../../.github/workflows/${name}`), "utf8")
const jobsOf = (text) =>
  new Map(
    text
      .split("\njobs:\n")[1]
      .split(/\n(?= {2}[\w-]+:\n)/)
      .map((block) => [/[\w-]+/.exec(block)[0], block])
  )
const sendsToApple = (job) => /APP_STORE_CONNECT_API_KEY_BASE64: \$/.test(job)

test("nothing of the Blood app reaches Apple or the public without the word that somebody types", () => {
  for (const name of WORKFLOWS) {
    const text = textOf(name)
    const input = text.split("\n      word:\n")[1].split(/\n {0,6}\w/)[0]
    assert.doesNotMatch(input, /default:/, name)
    const jobs = jobsOf(text)
    assert.match(
      jobs.get("word"),
      /\[\[ "\$WORD" == "send to Apple" \]\] \|\| \{.*exit 1; \}/,
      name
    )
    const careful = [...jobs].filter(
      ([, job]) => sendsToApple(job) || job.includes("contents: write")
    )
    assert.ok(careful.length > 0, name)
    for (const [job, block] of careful)
      assert.match(block.split("steps:")[0], /inputs\.word == 'send to Apple'/, `${name}: ${job}`)
  }
})

const inheritsAppleKey = (text) => sendsToApple(text.split("\njobs:\n")[0])
const mentionsBlood = (job) => /blood/i.test(job)
const buildsBlood = (job) => /\.\/b package|set-up-blood/.test(job)
const runsOnMac = (job) => /(?:runs-on|runner): .*(?:macos|xcode-\d)/i.test(job)
const waitsFor = (job) => /^ {4}needs: \[?([^\]\n]*)/m.exec(job)?.[1].split(/, */) ?? []

test("no other workflow can bring a Blood app to Apple", () => {
  const folder = join(import.meta.dirname, "../../.github/workflows")
  const others = readdirSync(folder).filter((name) => !WORKFLOWS.includes(name))
  const withKey = others.filter((name) => sendsToApple(textOf(name)))
  assert.ok(withKey.includes("release-alpha.yml"))

  for (const name of withKey) {
    assert.ok(!inheritsAppleKey(textOf(name)), name)

    const jobs = jobsOf(textOf(name))
    const builders = [...jobs.keys()].filter((job) => buildsBlood(jobs.get(job)))
    const senders = [...jobs.keys()].filter((job) => sendsToApple(jobs.get(job)))
    for (const job of builders) assert.ok(!runsOnMac(jobs.get(job)), `${name}: ${job} is on a Mac`)
    for (const job of senders) {
      assert.ok(!mentionsBlood(jobs.get(job)), `${name}: ${job} has the key and a Blood app`)
      const sources = waitsFor(jobs.get(job)).filter((source) => builders.includes(source))
      assert.deepEqual(sources, [], `${name}: ${job} waits for a Blood app`)
    }
  }
})
