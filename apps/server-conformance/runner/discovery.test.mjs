import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { sameOnBoth } from "./agents.mjs"
import { windowsVersion } from "./windows-agents.mjs"

const answering = (name, text, status = 0) =>
  [
    "#!/bin/sh",
    `printf '{"program":"${name}","args":"%s"}\\n' "$*" >> "$FAKE_AGENT_LOG"`,
    `echo "${text}"`,
    `exit ${status}`,
    ""
  ].join("\n")

const quietly = (text) => ["#!/bin/sh", `echo "${text}"`, ""].join("\n")

const install = (side, name, text, status) => {
  const path = join(side.base, "bin", name)
  if (process.platform === "win32") return windowsVersion(path, text, status)
  rmSync(path, { force: true })
  writeFileSync(path, answering(name, text, status), { mode: 0o755 })
}

const withoutForeignVersion = (side, harness) => {
  const { version, ...readiness } = harness.readiness
  if (version === undefined || readiness.path.startsWith(side.base)) return harness

  return { ...harness, readiness }
}

const found = async (side) => {
  const { value } = await side.ask(side.agents.discoverHarnesses)
  return value.map((harness) => withoutForeignVersion(side, harness))
}

const refresh = (side) => side.ask(side.agents.refreshEnvironment)
const refreshVersions = (side, ids) => side.ask(side.agents.refreshHarnessVersions(ids))

const scenarios = {
  "finds installed harnesses and their versions": async (side) => {
    install(side, "claude", "2.1.7 (Claude Code)")
    install(side, "gemini", "v0.9")
    install(side, "goose", "1.0.0-beta.2")
    install(side, "kilo", "no number here")
    install(side, "droid", "3.4.5", 1)
    return [await refresh(side), await found(side)]
  },
  "names a missing companion program": async (side) => {
    install(side, "amp-acp", "1.2.3")
    const outcomes = [await refresh(side), await found(side)]
    install(side, "amp", "4.5.6")
    return [...outcomes, await refresh(side), await found(side)]
  },
  "asks again only when told or when the program changed": async (side) => {
    install(side, "claude", "2.1.7")
    const outcomes = [await refresh(side), await found(side)]
    install(side, "claude", "2.1.8")
    outcomes.push(await found(side), await refresh(side), await found(side))
    install(side, "gemini", "1.0.0")
    outcomes.push(await refreshVersions(side, ["gemini", "nobody"]), await found(side))
    return outcomes
  },
  "looks in the usual places outside the path": async (side) => {
    const folder = join(side.home, ".opencode", "bin")
    mkdirSync(folder, { recursive: true })
    if (process.platform === "win32") windowsVersion(join(folder, "opencode"), "2.7.0", 0, false)
    else writeFileSync(join(folder, "opencode"), quietly("2.7.0"), { mode: 0o755 })
    const outcomes = [await refresh(side), await found(side)]
    rmSync(folder, { recursive: true })
    return [...outcomes, await found(side)]
  },
  "shares one refresh between clients": async (side) => {
    install(side, "claude", "2.1.7")
    const refreshed = await Promise.all([refresh(side), refresh(side), refresh(side)])
    return [refreshed, await found(side)]
  }
}

describe("finding installed harnesses", { concurrency: 3 }, () => {
  if (process.platform === "win32") {
    test("finds a Windows installation under LocalAppData", () =>
      sameOnBoth("codex", {}, async (side) => {
        const folder = join(side.home, "Programs", "harn")
        mkdirSync(folder, { recursive: true })
        windowsVersion(join(folder, "harn"), "3.8.0")
        return [await refresh(side), await found(side)]
      }))
  }
  for (const [name, act] of Object.entries(scenarios)) {
    test(name, () => sameOnBoth("codex", {}, act))
  }
})
