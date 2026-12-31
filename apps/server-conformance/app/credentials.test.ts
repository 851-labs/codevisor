import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import { describe, expect, it, onTestFinished } from "vitest"

import { shaped } from "./reading.js"
import { setForTest, temporaryHome } from "./stand-in-server.js"

const FILES = {
  pi: ".pi/agent/auth.json",
  opencode: ".local/share/opencode/auth.json",
  codex: ".codex/auth.json",
  devin: ".local/share/devin/credentials.toml"
}
type Kind = keyof typeof FILES

const unsetForTest = (name: string): void => {
  const before = process.env[name]
  delete process.env[name]
  onTestFinished(() => {
    if (before !== undefined) process.env[name] = before
  })
}

const startMachine = async (id: string) => {
  const home = temporaryHome()
  setForTest("HOME", home)
  setForTest("BLOOD_SERVER_SHARES_CREDENTIALS", "1")
  for (const name of ["XDG_DATA_HOME", "CODEX_HOME", "PI_CODING_AGENT_DIR"]) unsetForTest(name)
  const { services } = await makeServices(id)
  const server = await startWithApp(services)
  const call = async (method: string, path: string, body?: unknown) =>
    (
      await jsonRequest(
        server,
        path,
        body === undefined ? { method } : { method, body: JSON.stringify(body) }
      )
    ).body
  const write = (kind: Kind, content: unknown) => {
    mkdirSync(dirname(join(home, FILES[kind])), { recursive: true })
    writeFileSync(
      join(home, FILES[kind]),
      typeof content === "string" ? content : JSON.stringify(content)
    )
  }
  const read = (kind: Kind): unknown => {
    const text = readFileSync(join(home, FILES[kind]), "utf8")
    return kind === "devin" ? text : JSON.parse(text)
  }
  return { call, write, read, has: (kind: Kind) => existsSync(join(home, FILES[kind])) }
}

type Machine = Awaited<ReturnType<typeof startMachine>>
const reconcile = (machine: Machine) => machine.call("POST", "/v1/sync/credentials/reconcile")
const carry = async (from: Machine, to: Machine) => {
  const shared = shaped<{ entries: unknown }>(
    await from.call("GET", "/v1/sync/harness-credentials")
  )
  await to.call("PUT", "/v1/sync/harness-credentials", { entries: shared.entries })
  return reconcile(to)
}

const stamp = (wallMs: number) => ({ wallMs, counter: 0, deviceId: "other" })

describe("sharing sign-in files on the Blood server", () => {
  it("shares keys, keeps this machine's own sign-ins, and follows removals", async () => {
    const first = await startMachine("keys-a")
    first.write("pi", {
      zed: { type: "api_key", key: "z" },
      anthropic: { type: "oauth", refresh: "mine" }
    })
    first.write("opencode", { openai: { type: "api", key: "o" } })
    first.write("codex", { OPENAI_API_KEY: "c" })
    first.write("devin", 'token = "d"\n')
    expect(await reconcile(first)).toEqual({
      published: ["pi-auth", "opencode-auth", "codex-auth-file", "devin-credentials-file"],
      applied: [],
      removed: [],
      failed: []
    })
    expect(JSON.stringify(await first.call("GET", "/v1/sync/harness-credentials"))).not.toContain(
      "mine"
    )

    const second = await startMachine("keys-b")
    second.write("opencode", { openai: { type: "oauth", refresh: "theirs" } })
    second.write("codex", { tokens: { refresh_token: "theirs" } })
    expect(await carry(first, second)).toMatchObject({ failed: [] })
    expect(second.read("pi")).toEqual({ zed: { type: "api_key", key: "z" } })
    expect(second.read("opencode")).toEqual({ openai: { type: "oauth", refresh: "theirs" } })
    expect(second.read("codex")).toEqual({ tokens: { refresh_token: "theirs" } })
    expect(second.read("devin")).toBe('token = "d"\n')

    second.write("codex", {})
    expect(await reconcile(second)).toMatchObject({ applied: ["codex-auth-file"] })
    expect(second.read("codex")).toEqual({ OPENAI_API_KEY: "c" })

    writeFileSync(join(process.env["HOME"]!, FILES.pi), "not json")
    expect(await reconcile(second)).toMatchObject({ failed: [{ id: "pi-auth" }] })
  })

  it("mirrors shared OpenCode profiles as accounts", async () => {
    const machine = await startMachine("profiles-a")
    const id = "shared-01234567-89ab-cdef-0123-456789abcdef"
    const share = (wallMs: number, profiles: ReadonlyArray<unknown>, activeProfileId: string) =>
      machine.call("PUT", "/v1/sync/harness-credentials", {
        entries: [
          {
            key: "profiles:opencode",
            value: JSON.stringify({ profiles, activeProfileId }),
            timestamp: stamp(wallMs)
          },
          {
            key: `opencode-profile:${id}`,
            value: JSON.stringify({ groq: { type: "api", key: "g" } }),
            timestamp: stamp(wallMs)
          }
        ]
      })

    await share(1, [{ id, label: "Work" }], id)
    expect(await reconcile(machine)).toMatchObject({
      applied: [`opencode-profile:${id}`],
      failed: []
    })
    await machine.call("POST", "/v1/sync/accounts/publish")
    const roster = await machine.call("GET", "/v1/sync/harness-accounts")
    expect(JSON.stringify(roster)).toContain('"label":"Work"')

    await share(2, [], "default")
    expect(await reconcile(machine)).toMatchObject({ failed: [] })
    await share(3, [{ id: "bad", label: "Bad" }], "default")
    expect(await reconcile(machine)).toMatchObject({
      failed: [{ id: "profiles:opencode", reason: "Invalid shared OpenCode profile" }]
    })
  })
})
