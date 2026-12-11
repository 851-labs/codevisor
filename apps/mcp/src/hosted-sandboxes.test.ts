import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  execute,
  presence,
  resultOf,
  startHosted,
  type CloudCall,
  type Hosted
} from "./hosted-test-support.js"

const running: Array<Hosted> = []
const folders: Array<string> = []

const offline = async (): Promise<Hosted> => {
  const instance = await startHosted()
  instance.account.machines = [presence({ online: false })]
  running.push(instance)
  return instance
}

afterEach(async () => {
  for (const instance of running.splice(0)) await instance.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const sandbox = { id: "sbx-1", name: "Hi", provider: "daytona", state: "creating" }

const answers = (call: CloudCall): { status: number; body?: unknown } => {
  if (call.path === "/api/sandbox-profiles") {
    return {
      status: 200,
      body: { profiles: [{ id: "prof-1", name: "Small", provider: "daytona" }] }
    }
  }
  if (call.path === "/api/agents") {
    return {
      status: 202,
      body: {
        sandboxId: "sbx-1",
        title: "Hi",
        projectId: "p-1",
        profileId: "prof-1",
        state: "creating"
      }
    }
  }
  if (call.path === "/api/sandboxes/sbx-1/wait") {
    return { status: 200, body: { sandbox: { ...sandbox, state: "ready" }, timedOut: false } }
  }
  if (call.method === "DELETE") return { status: 202, body: { ...sandbox, state: "destroying" } }
  return { status: 200, body: sandbox }
}

describe("sandboxes through the hosted MCP with none of your machines online", () => {
  it("lists profiles, starts an agent on a new sandbox, waits, pauses, wakes and destroys it on Codevisor Cloud", async () => {
    const { connect, account } = await offline()
    account.cloudAnswer = answers
    const client = await connect("token-claude")

    const profiles = await execute(client, `async () => sandboxes.profiles_list()`)
    const started = await execute(
      client,
      `async () => agents.start({ sandbox: "Small", project: "Hello-World", harness: "codex", prompt: "Say hi", title: "Hi" })`
    )
    const waited = await execute(client, `async () => sandboxes.wait({ sandboxId: "sbx-1" })`)
    await execute(client, `async () => sandboxes.pause({ sandboxId: "sbx-1" })`)
    await execute(client, `async () => sandboxes.wake({ sandboxId: "sbx-1" })`)
    const unconfirmed = await execute(
      client,
      `async () => sandboxes.destroy({ sandboxId: "sbx-1" })`
    )
    await execute(client, `async () => sandboxes.destroy({ sandboxId: "sbx-1", confirm: true })`)

    expect(resultOf(profiles.text)).toMatchObject({
      items: [{ profileId: "prof-1", name: "Small" }]
    })
    expect(resultOf(started.text)).toMatchObject({ sandboxId: "sbx-1", state: "creating" })
    expect(resultOf(waited.text)).toMatchObject({ timedOut: false })
    expect(unconfirmed.text).toContain("requires confirm: true")
    expect(account.cloudCalls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/sandbox-profiles",
      "POST /api/agents",
      "POST /api/sandboxes/sbx-1/wait",
      "POST /api/sandboxes/sbx-1/pause",
      "POST /api/sandboxes/sbx-1/wake",
      "DELETE /api/sandboxes/sbx-1"
    ])
    expect(account.cloudCalls[1]?.body).toEqual({
      sandbox: "Small",
      project: "Hello-World",
      harness: "codex",
      prompt: "Say hi",
      title: "Hi"
    })
    expect(new Set(account.cloudCalls.map((call) => call.authorization))).toEqual(
      new Set(["Bearer cloud-token-grant-claude"])
    )
    expect(account.calls).toEqual([])
  })

  it("passes Codevisor Cloud's refusal back as the tool's error", async () => {
    const { connect } = await offline()
    const client = await connect("token-claude")

    const refused = await execute(client, `async () => sandboxes.list()`)

    expect(refused).toMatchObject({ isError: true })
    expect(refused.text).toContain("Turn on sandboxes first")
  })

  it("still sends sandbox calls to an online machine, never to a sandbox, and talks to a sandbox's agent on it", async () => {
    const { connect, account } = await offline()
    account.machines = [
      presence({
        deviceId: "d-sbx",
        serverId: "m-sbx",
        name: "Hi",
        ephemeral: { provider: "daytona", ownerDeviceId: "codevisor-cloud" }
      }),
      presence()
    ]
    const client = await connect("token-claude")

    await execute(client, `async () => sandboxes.list()`)
    await execute(client, `async () => agents.start({ sandbox: "Small", prompt: "x", title: "x" })`)
    await execute(
      client,
      `async () => agents.message({ agentId: "a-1", text: "And now?", machine: "m-sbx" })`
    )

    expect(account.calls.map((call) => [call.deviceId, call.path])).toEqual([
      ["device-studio", "codevisor.sandboxes.list"],
      ["device-studio", "codevisor.agents.start"],
      ["d-sbx", "codevisor.agents.message"]
    ])
    expect(account.cloudCalls).toEqual([])
  })

  it("serves your own skills from Codevisor Cloud's copy alongside the built-in guides", async () => {
    const { connect, account } = await offline()
    const folder = mkdtempSync(join(tmpdir(), "codevisor-hosted-skill-"))
    folders.push(folder)
    writeFileSync(
      join(folder, "SKILL.md"),
      "---\nname: release-notes\ndescription: Use when writing release notes\n---\n\nWrite them short."
    )
    const archive = execFileSync("tar", ["-czf", "-", "-C", folder, "."], {
      env: { ...process.env, COPYFILE_DISABLE: "1" }
    })
    account.cloudSkills = [
      { name: "release-notes", hash: "a".repeat(64), archive },
      { name: "codevisor", hash: "b".repeat(64), archive }
    ]
    const client = await connect("token-claude")

    const { tools } = await client.listTools()
    const description = tools.find((tool) => tool.name === "skills")?.description ?? ""
    const own = await client.callTool({ name: "skills", arguments: { name: "release-notes" } })
    const guide = await client.callTool({ name: "skills", arguments: { name: "codevisor" } })

    expect(description).toContain("release-notes")
    expect(description).toContain("Use when writing release notes")
    expect(description).toContain("as your machines last uploaded them")
    expect(JSON.stringify(own.content)).toContain("Write them short.")
    expect(JSON.stringify(guide.content)).not.toContain("Write them short.")
  })
})
