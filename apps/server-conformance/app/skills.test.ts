import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import { makeSkillStore } from "@codevisor/skills"
import { makeBlobStore } from "@codevisor/sync"
import { describe, expect, it, onTestFinished } from "vitest"

import { portOf, shaped } from "./reading.js"
import { temporaryHome } from "./stand-in-server.js"

const startMachine = async (id: string) => {
  const home = temporaryHome()
  const { services } = await makeServices(id)
  const skills = makeSkillStore({ dir: join(home, "skills") })
  const blobs = makeBlobStore(join(home, "blobs"))
  const server = await startWithApp({ ...services, skills, syncBlobs: blobs })
  const call = async (method: string, path: string, body?: unknown) => {
    const init = body === undefined ? { method } : { method, body: JSON.stringify(body) }
    return jsonRequest(server, path, init)
  }
  return { server, home, skills, blobs, call }
}

const sheet = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: About ${name}\n---\n${body}\n`

const serve = async (files: Record<string, Buffer | string>): Promise<string> => {
  const site = createServer((request, response) => {
    const file = files[request.url ?? ""]
    response.writeHead(file === undefined ? 404 : 200)
    response.end(file)
  })
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => void site.close())
  return `http://127.0.0.1:${portOf(site)}`
}

describe("skills on the Blood server", () => {
  it("creates, reads, edits and removes skills", async () => {
    const { call, home } = await startMachine("skills-a")

    const made = await call("POST", "/v1/skills", {
      name: "Deploy It!",
      description: "Ship: safely"
    })
    expect(made).toMatchObject({
      status: 201,
      body: {
        dir: join(home, "skills"),
        skills: [{ directoryName: "deploy-it", name: "Deploy It!", description: "Ship: safely" }]
      }
    })
    expect(await call("POST", "/v1/skills", { name: "deploy it", description: "" })).toEqual({
      status: 409,
      body: { code: "conflict", error: "A skill named deploy-it already exists" }
    })
    expect(await call("POST", "/v1/skills", { name: "Codevisor", description: "" })).toMatchObject({
      status: 409,
      body: { error: "codevisor is a built-in Codevisor skill" }
    })
    expect(await call("PUT", "/v1/skills/deploy-it", { content: "no heading" })).toMatchObject({
      status: 400,
      body: { code: "invalid", error: "Include a name and description in the SKILL.md frontmatter" }
    })
    expect(
      (await call("PUT", "/v1/skills/deploy-it", { content: sheet("Deploy", "Go.") })).status
    ).toBe(200)
    expect((await call("GET", "/v1/skills/deploy-it")).body).toEqual({
      content: sheet("Deploy", "Go.")
    })
    expect((await call("GET", "/v1/skills/..%2Fblobs")).status).toBe(400)
    expect((await call("DELETE", "/v1/skills/deploy-it")).body).toMatchObject({ skills: [] })
    expect((await call("DELETE", "/v1/skills/deploy-it")).status).toBe(404)
  })

  it("imports chosen skills from a Git folder", async () => {
    const { call, home } = await startMachine("skills-git")
    const repo = join(home, "repo")
    mkdirSync(join(repo, "skills", "alpha", "scripts"), { recursive: true })
    mkdirSync(join(repo, "skills", "beta"), { recursive: true })
    writeFileSync(join(repo, "skills", "alpha", "SKILL.md"), sheet("Alpha", "One."))
    writeFileSync(join(repo, "skills", "alpha", "scripts", "run.sh"), "echo hi\n", { mode: 0o755 })
    writeFileSync(join(repo, "skills", "alpha", "metadata.json"), "{}")
    writeFileSync(join(repo, "skills", "beta", "SKILL.md"), sheet("Beta", "Two."))
    const git = (...words: Array<string>) => execFileSync("git", ["-C", repo, ...words])
    git("init", "-q", "-b", "main")
    git("add", ".")
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "skills")

    const offered = await call("POST", "/v1/skills/discover-remote", { source: repo })
    expect(offered).toEqual({
      status: 200,
      body: {
        skills: [
          {
            alreadyExists: false,
            directoryName: "alpha",
            name: "Alpha",
            description: "About Alpha"
          },
          { alreadyExists: false, directoryName: "beta", name: "Beta", description: "About Beta" }
        ]
      }
    })
    const brought = await call("POST", "/v1/skills/import-remote", {
      source: repo,
      skillNames: ["alpha"]
    })
    expect(brought).toMatchObject({ status: 201, body: { skills: [{ directoryName: "alpha" }] } })
    expect(existsSync(join(home, "skills", "alpha", "scripts", "run.sh"))).toBe(true)
    expect(existsSync(join(home, "skills", "alpha", "metadata.json"))).toBe(false)
    expect(
      await call("POST", "/v1/skills/import-remote", { source: repo, skillNames: ["alpha"] })
    ).toMatchObject({
      status: 409,
      body: { error: `Every skill in ${repo} already exists (alpha)` }
    })
    expect(
      (await call("POST", "/v1/skills/import-remote", { source: repo, skillNames: ["gamma"] }))
        .status
    ).toBe(404)
    expect(await call("POST", "/v1/skills/discover-remote", { source: "nope" })).toMatchObject({
      status: 400,
      body: {
        error: "Unrecognized skill source: nope — use owner/repo, owner/repo/path, or a git URL"
      }
    })
  })

  it("imports skills a website offers and drops the ones it can't trust", async () => {
    const { call, home } = await startMachine("skills-site")
    const packed = join(home, "packed")
    mkdirSync(packed)
    writeFileSync(join(packed, "SKILL.md"), sheet("Packed", "Zipped."))
    const archive = execFileSync("tar", ["-czf", "-", "-C", packed, "."])
    const digest = `sha256:${createHash("sha256").update(archive).digest("hex")}`
    const site = await serve({
      "/.well-known/agent-skills/index.json": JSON.stringify({
        skills: [
          { name: "plain", type: "skill-md", url: "plain/SKILL.md" },
          { name: "packed", type: "archive", url: "packed.tgz", digest },
          { name: "forged", type: "archive", url: "packed.tgz", digest: "sha256:00" },
          { name: "listed", files: ["SKILL.md", "notes/a.txt", "../escape.txt"] }
        ]
      }),
      "/.well-known/agent-skills/plain/SKILL.md": sheet("Plain", "Text."),
      "/.well-known/agent-skills/packed.tgz": archive,
      "/.well-known/agent-skills/listed/SKILL.md": sheet("Listed", "Files."),
      "/.well-known/agent-skills/listed/notes/a.txt": "a"
    })

    const brought = await call("POST", "/v1/skills/import-remote", { source: `${site}/` })

    expect(brought.status).toBe(201)
    expect(
      shaped<{ skills: Array<{ directoryName: string }> }>(brought.body).skills.map(
        (skill) => skill.directoryName
      )
    ).toEqual(["listed", "packed", "plain"])
    expect(readFileSync(join(home, "skills", "listed", "notes", "a.txt"), "utf8")).toBe("a")
  })

  it("carries skills between two machines", async () => {
    const first = await startMachine("sync-a")
    const second = await startMachine("sync-b")
    await first.call("POST", "/v1/skills", { name: "Deploy", description: "ship it" })
    writeFileSync(join(first.home, "skills", "deploy", ".DS_Store"), "junk")
    await second.skills.create({ name: "Deploy", description: "another one" })

    const shared = await first.call("POST", "/v1/sync/skills/reconcile")
    expect(shared.status).toBe(200)
    const carried = async (from: typeof first, to: typeof first) => {
      const { entries } = shaped<{
        entries: Array<{ value: { hash: string } | null }>
      }>((await from.call("GET", "/v1/sync/codevisor-skills")).body)
      for (const entry of entries) {
        if (entry.value === null) continue
        const bytes = await (
          await fetch(`${from.server.url}/v1/sync/blobs/${entry.value.hash}`)
        ).arrayBuffer()
        const kept = await fetch(`${to.server.url}/v1/sync/blobs/${entry.value.hash}`, {
          method: "PUT",
          body: bytes
        })
        expect(kept.status).toBe(200)
      }
      await to.call("PUT", "/v1/sync/codevisor-skills", { entries })
      return (await to.call("POST", "/v1/sync/skills/reconcile")).body
    }

    expect(await carried(first, second)).toMatchObject({
      published: ["deploy-2"],
      applied: ["deploy"],
      renamed: [{ from: "deploy", to: "deploy-2" }],
      missingBlobs: []
    })
    expect(await carried(second, first)).toMatchObject({ applied: ["deploy-2"] })
    expect(readFileSync(join(first.home, "skills", "deploy-2", "SKILL.md"), "utf8")).toContain(
      "another one"
    )

    await first.call("DELETE", "/v1/skills/deploy")
    await first.call("POST", "/v1/sync/skills/reconcile")
    expect(await carried(first, second)).toMatchObject({ removed: ["deploy"] })
    expect(existsSync(join(second.home, "skills", "deploy"))).toBe(false)
  })
})
