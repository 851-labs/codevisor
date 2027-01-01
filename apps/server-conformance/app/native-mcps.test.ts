import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import type { NativeMcpManager } from "@codevisor/mcp"
import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import { describe, expect, it } from "vitest"

import { expectPrivateFile, makePrivate } from "./private-file.js"
import { shaped } from "./reading.js"
import { homeWithStandIns, setForTest } from "./stand-in-server.js"

interface Entry {
  readonly serverName: string
  readonly [field: string]: unknown
}

interface Scan {
  readonly candidates: ReadonlyArray<{
    readonly identity: string
    readonly foundIn: ReadonlyArray<string>
  }>
  readonly harnesses: ReadonlyArray<{
    readonly harnessId: string
    readonly exists: boolean
    readonly error?: string
    readonly servers: ReadonlyArray<Entry>
  }>
}

const GONE = "http://127.0.0.1:9/mcp"

const CLAUDE = `{
    // personal settings — do not lose this comment
    "numStartups": 42,
    "mcpServers": {
        "docs": {
            "command": "npx",
            "args": ["-y", "docs-mcp"],
            "env": { "TOKEN": "$SECRET" }
        },
        "linear": {
            "type": "http",
            "url": "https://MCP.linear.app/mcp/",
            "headers": { "X-Key": "v" }
        }
    },
    "projects": { "/Users/u/app": { "history": ["one"] } }
}`

const CODEX = `# Codex configuration
model = "gpt-5.2-codex"

[mcp_servers.docs]
command = "npx"
args = ["-y", "docs-mcp"]

[mcp_servers.docs.env]
TOKEN = "secret"

# keep me: linear notes
[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"

[mcp_servers.node_repl]
command = "hidden"

[profiles.fast]
model = "gpt-5.1"
`

const startMachine = async (files: Record<string, string>) => {
  const home = homeWithStandIns(["npx"], (folder) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true })
      writeFileSync(join(folder, path), content)
    }
  })
  setForTest("CODEX_HOME", "")
  setForTest("XDG_CONFIG_HOME", "")
  const { services } = await makeServices("native-a")
  const nativeMcp = shaped<NativeMcpManager>({})
  const server = await startWithApp({ ...services, nativeMcp })
  const call = (method: string, path: string, body?: unknown) =>
    jsonRequest(server, `/v1/native-mcps${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  const scan = async () => shaped<Scan>((await call("GET", "")).body)
  const read = (path: string) => readFileSync(join(home, path), "utf8")
  return { home, server, call, scan, read }
}

const group = (scan: Scan, id: string) => {
  const found = scan.harnesses.find((harness) => harness.harnessId === id)
  if (found === undefined) throw new Error(`No ${id} in the scan`)
  return found
}

const namesOf = (scan: Scan, id: string) =>
  group(scan, id)
    .servers.map((server) => server.serverName)
    .toSorted()

describe("tool servers set up in other agents on the Blood server", () => {
  it("lists them with their secrets left out", async () => {
    const { scan } = await startMachine({
      ".claude.json": CLAUDE,
      ".codex/config.toml": CODEX,
      ".config/goose/config.yaml":
        "extensions:\n  notes:\n    cmd: uvx\n    args: [notes]\n    enabled: false\n",
      ".gemini/settings.json": "not json"
    })

    const found = await scan()

    expect(namesOf(found, "claude-code")).toEqual(["docs", "linear"])
    expect(group(found, "claude-code").servers[0]).toMatchObject({
      command: "npx",
      args: ["-y", "docs-mcp"],
      envNames: ["TOKEN"],
      identity: "docs-mcp",
      transport: "stdio",
      supportsRemove: true,
      supportsDisable: false
    })
    expect(namesOf(found, "codex")).toEqual(["docs", "linear"])
    expect(group(found, "goose").servers).toMatchObject([
      { serverName: "notes", enabled: false, supportsRemove: false }
    ])
    expect(group(found, "gemini")).toMatchObject({
      exists: true,
      error: "invalid JSON at offset 0: InvalidSymbol"
    })
    expect(group(found, "opencode")).toMatchObject({ exists: false, servers: [] })
    expect(found.candidates).toMatchObject([
      { identity: "docs-mcp", foundIn: ["claude-code", "codex"] },
      { identity: "https://mcp.linear.app/mcp", foundIn: ["claude-code", "codex"] },
      { identity: "uvx notes", foundIn: ["goose"] }
    ])
    expect(JSON.stringify(found)).not.toContain("secret")
  })

  it("imports them once, keeping their secrets", async () => {
    const { call, server } = await startMachine({
      ".claude.json": CLAUDE.replace("https://MCP.linear.app/mcp/", GONE)
    })

    const first = await call("POST", "/import", { identities: ["docs-mcp", GONE, "nowhere"] })
    const second = await call("POST", "/import", { identities: ["docs-mcp"] })

    expect(first.body).toMatchObject({
      outcomes: [
        {
          identity: "docs-mcp",
          status: "imported",
          serverName: "docs",
          warnings: [expect.stringContaining("TOKEN")]
        },
        { status: "imported", serverName: "linear", warnings: [] },
        { status: "failed", detail: expect.stringContaining("Not found in any harness") }
      ]
    })
    expect(second.body).toMatchObject({ outcomes: [{ status: "skipped" }] })
    expect((await jsonRequest(server, "/v1/mcps")).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "docs", environmentNames: ["TOKEN"] }),
        expect.objectContaining({ name: "linear", headerNames: ["X-Key"] })
      ])
    )
  })

  it("removes an entry and puts it back, leaving the rest of the file alone", async () => {
    const { call, home, read } = await startMachine({
      ".claude.json": CLAUDE,
      ".codex/config.toml": CODEX
    })
    makePrivate(join(home, ".claude.json"))

    const removed = shaped<{
      removal: { id: string }
      scan: Scan
    }>((await call("POST", "/remove", { harnessId: "claude-code", serverName: "docs" })).body)

    expect(namesOf(removed.scan, "claude-code")).toEqual(["linear"])
    expect(read(".claude.json")).toContain("// personal settings — do not lose this comment")
    expect(read(".claude.json")).toContain('"projects": { "/Users/u/app": { "history": ["one"] } }')
    expect(read(".claude.json")).not.toContain("docs-mcp")
    expectPrivateFile(join(home, ".claude.json"))

    const restored = await call("POST", `/removals/${removed.removal.id}/restore`)
    expect(namesOf(shaped<Scan>(restored.body), "claude-code")).toEqual(["docs", "linear"])
    expectPrivateFile(join(home, ".claude.json"))
    expect(read(".claude.json")).toContain('"TOKEN": "$SECRET"')
    expect((await call("GET", "/removals")).body).toEqual([])
    expect((await call("POST", `/removals/${removed.removal.id}/restore`)).status).toBe(404)
  })

  it("edits a Codex config through its link without touching other tables", async () => {
    const windows = process.platform === "win32"
    const target = windows ? "dotfiles/config.toml" : "dotfiles/codex.toml"
    const { call, home, read } = await startMachine({ [target]: CODEX })
    const link = join(home, windows ? ".codex" : ".codex/config.toml")
    if (windows) symlinkSync(join(home, "dotfiles"), link, "junction")
    else {
      mkdirSync(join(home, ".codex"))
      symlinkSync(join(home, target), link)
    }

    const removed = await call("POST", "/remove", { harnessId: "codex", serverName: "docs" })
    expect(removed.status).toBe(200)
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(read(target)).toContain("# keep me: linear notes\n[mcp_servers.linear]")
    expect(read(target)).not.toContain("docs")

    const { removal } = shaped<{ removal: { id: string } }>(removed.body)
    const restored = await call("POST", `/removals/${removal.id}/restore`)
    expect(namesOf(shaped<Scan>(restored.body), "codex")).toEqual(["docs", "linear"])
    expect(read(target)).toContain('[mcp_servers.docs.env]\nTOKEN = "secret"')
  })

  it("keeps both edits when two entries are removed at once", async () => {
    const { call, read } = await startMachine({ ".claude.json": CLAUDE })

    const answers = await Promise.all(
      ["docs", "linear"].map((serverName) =>
        call("POST", "/remove", { harnessId: "claude-code", serverName })
      )
    )

    expect(answers.map((answer) => answer.status)).toEqual([200, 200])
    expect(read(".claude.json")).toMatch(/"mcpServers": \{\s*\}/)
    expect((await call("GET", "/removals")).body).toHaveLength(2)
  })

  it("switches entries on and off in both spellings", async () => {
    const { call, read } = await startMachine({
      ".config/opencode/opencode.json": `{\n  "mcp": {\n    "local": { "type": "local", "command": ["bun", "server.ts"] }\n  }\n}\n`,
      ".cline/data/settings/cline_mcp_settings.json": `{ "mcpServers": { "docs": { "command": "docs-mcp" } } }`
    })

    const off = await call("POST", "/set-enabled", {
      harnessId: "opencode",
      serverName: "local",
      enabled: false
    })
    await call("POST", "/set-enabled", { harnessId: "cline", serverName: "docs", enabled: false })

    expect(group(shaped<Scan>(off.body), "opencode").servers).toMatchObject([{ enabled: false }])
    expect(read(".config/opencode/opencode.json")).toContain('"enabled": false')
    expect(JSON.parse(read(".cline/data/settings/cline_mcp_settings.json"))).toMatchObject({
      mcpServers: { docs: { disabled: true } }
    })
  })

  it("says why it can't edit", async () => {
    const inline = `[mcp_servers]\ndocs = { command = "docs-mcp" }\n`
    const { call, home, read } = await startMachine({
      ".codex/config.toml": inline,
      ".claude.json": CLAUDE,
      ".config/goose/config.yaml": "extensions: {}\n"
    })
    const remove = (harnessId: string, serverName: string) =>
      call("POST", "/remove", { harnessId, serverName })

    expect(await remove("codex", "docs")).toMatchObject({
      status: 422,
      body: { code: "unsupported" }
    })
    expect(read(".codex/config.toml")).toBe(inline)
    expect(await remove("goose", "docs")).toMatchObject({ status: 422 })
    expect(await remove("nobody", "docs")).toMatchObject({
      status: 404,
      body: { code: "notFound" }
    })
    expect(await remove("claude-code", "ghost")).toMatchObject({ status: 404 })
    expect(await remove("gemini", "docs")).toMatchObject({ status: 404 })
    expect(existsSync(join(home, ".gemini"))).toBe(false)
    expect(
      await call("POST", "/set-enabled", {
        harnessId: "claude-code",
        serverName: "docs",
        enabled: false
      })
    ).toMatchObject({ status: 422 })
  })
})
