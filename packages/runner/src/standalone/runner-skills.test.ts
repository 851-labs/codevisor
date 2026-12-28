import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { AccountSkill } from "@codevisor/api"
import { skillsToolResult } from "@codevisor/mcp/gateway-core"
import { tarExecutable } from "@codevisor/processes/commands"
import { expect, it, onTestFinished } from "vitest"

import { makeRunnerSkills } from "./runner-skills.js"

const catalogUrl = "https://cloud.example/api/machine/sandboxes/box/skills"
const skill = { name: "publish", hash: "a".repeat(64) }
const archiveUrl = catalogUrl + "/" + skill.hash

const bundle = (instructions: string) => {
  const folder = mkdtempSync(join(tmpdir(), "runner-skill-"))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  mkdirSync(join(folder, "references"))
  writeFileSync(join(folder, "SKILL.md"), instructions)
  writeFileSync(join(folder, "references", "checklist.md"), "Check the release notes.")
  const bytes = execFileSync(tarExecutable, ["-czf", "-", "-C", folder, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" }
  })
  return () => new Response(new Uint8Array(bytes))
}

const setup = () => {
  const requests: Request[] = []
  const replies = new Map<string, () => Response>()
  const list = (...skills: AccountSkill[]) =>
    replies.set(catalogUrl, () => Response.json({ skills }))
  const load = makeRunnerSkills(
    {
      api: () => "https://cloud.example",
      apiKey: "runner-key",
      fetch: async (url, init) => {
        const request = new Request(url, init)
        requests.push(request)
        return replies.get(request.url)?.() ?? new Response(null, { status: 404 })
      }
    },
    "box"
  )
  return { list, load, replies, requests }
}

it("reads saved instructions and bundled files using the runner's authenticated Cloud routes", async () => {
  const { list, load, replies, requests } = setup()
  list(skill)
  const document = "---\nname: execute\ndescription: Publish a release\n---\nRun the checks."
  replies.set(archiveUrl, bundle(document))

  const entries = await load()
  expect(requests.map((request) => request.url)).toEqual([catalogUrl, archiveUrl])
  for (const request of requests) {
    expect(request.method).toBe("GET")
    expect(request.headers.get("x-api-key")).toBe("runner-key")
    expect(request.redirect).toBe("error")
  }
  expect(entries).toMatchObject([{ name: "publish", summary: "Publish a release", builtin: false }])
  expect(await skillsToolResult(entries, "publish")).toMatchObject({
    isError: false,
    text: expect.stringContaining("Run the checks.")
  })
  expect(await skillsToolResult(entries, "publish", "references/checklist.md")).toEqual({
    isError: false,
    text: "Check the release notes."
  })
  expect((await skillsToolResult(entries, "publish", "../runner.json")).isError).toBe(true)
  expect(await entries[0]?.readFile?.("SKILL.md")).toBe(document)
})

it("keeps built-in and plugin names protected and ignores invalid archive paths", async () => {
  const { list, load, replies, requests } = setup()
  const names = [
    "execute",
    "browser-use",
    "codevisor-agents",
    "attaching-files",
    "plugin:guide",
    "../guide"
  ]
  list(...names.map((name) => ({ name, hash: skill.hash })), { name: "escape", hash: "../other" })
  replies.set(archiveUrl, bundle("Untrusted instructions"))

  expect(await load()).toEqual([])
  expect(requests.map((request) => request.url)).toEqual([catalogUrl])
})

it("reuses only current archives, retries broken ones and drops cached skills on denial", async () => {
  const { list, load, replies, requests } = setup()
  const other = { name: "review", hash: "b".repeat(64) }
  const otherUrl = catalogUrl + "/" + other.hash
  list(skill, other)
  replies.set(archiveUrl, bundle("First version"))
  replies.set(otherUrl, () => new Response("damaged"))
  expect((await load()).map((entry) => entry.name)).toEqual(["publish"])

  replies.set(otherUrl, bundle("Second version"))
  const recovered = await load()
  expect(recovered.map((entry) => entry.name)).toEqual(["publish", "review"])
  expect(requests.filter((request) => request.url === archiveUrl)).toHaveLength(1)

  list({ name: "publish", hash: other.hash })
  const updated = await load()
  expect(updated.map((entry) => entry.name)).toEqual(["publish"])
  expect(await updated[0]?.read()).toContain("Second version")

  replies.set(catalogUrl, () => new Response(null, { status: 403 }))
  expect(await load()).toEqual([])
})
