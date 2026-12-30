import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { DatabaseError } from "@codevisor/db"
import { makeSkillStore } from "@codevisor/skills"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import type { CodevisorServerServices } from "../server-context.js"
import {
  jsonRequest,
  listSubjectEvents,
  makeServices,
  run,
  startWithApp,
  tempDirs,
  waitFor
} from "../test-support.js"
import { expandCodevisorSkills, withCodevisorSkills } from "./prompt-skills.js"
import { field, itemsOf } from "./response-test-support.js"

const NOTE =
  "The user invoked the Codevisor skill `release-notes`. Before anything else, read it with the Codevisor `skills` tool (pass the skill's name) and follow its instructions for this request."

describe("Codevisor skills in prompts", () => {
  it("turns a store skill's token into text and asks the agent to load it", () => {
    expect(expandCodevisorSkills("/release-notes for v2.", ["release-notes"], undefined)).toBe(
      `\`release-notes\` for v2.\n\n<codevisor-skills>\n${NOTE}\n</codevisor-skills>`
    )
    expect(expandCodevisorSkills("then $release-notes.", ["release-notes"], undefined)).toBe(
      `then \`release-notes\`.\n\n<codevisor-skills>\n${NOTE}\n</codevisor-skills>`
    )
  })

  it("names every invoked store skill once", () => {
    expect(
      expandCodevisorSkills("$triage then $ship, then $triage again", ["triage", "ship"], undefined)
    ).toBe(
      "`triage` then `ship`, then `triage` again\n\n<codevisor-skills>\nThe user invoked these Codevisor skills `triage`, `ship`. Before anything else, read each one with the Codevisor `skills` tool (pass the skill's name) and follow their instructions for this request.\n</codevisor-skills>"
    )
  })

  it("sends the prompt unchanged when the skill list can't be read", async () => {
    const { services: base } = await makeServices()
    const services: CodevisorServerServices = {
      ...base,
      db: {
        ...base.db,
        getSessionSummary: () =>
          Effect.fail(new DatabaseError({ operation: "getSessionSummary", message: "gone" }))
      }
    }
    expect(await withCodevisorSkills(services, "session", "/release-notes", undefined)).toBe(
      "/release-notes"
    )
    const { mcp: _mcp, ...withoutMcp } = base
    expect(await withCodevisorSkills(withoutMcp, "session", "/release-notes", undefined)).toBe(
      "/release-notes"
    )
  })

  it("leaves harness skills, skills not offered, and paths alone", () => {
    const native = { invocationPrefix: "/", skills: [{ invocation: "/review", name: "review" }] }
    expect(expandCodevisorSkills("/review it", ["review"], native)).toBe("/review it")
    const prompt = "/review src/release-notes and /execute the plan"
    expect(expandCodevisorSkills(prompt, ["review", "release-notes"], native)).toBe(prompt)
  })

  it("protects the native name and the advertised selector for either skill prefix", () => {
    for (const invocationPrefix of ["/", "$"]) {
      const native = {
        invocationPrefix,
        skills: [{ invocation: `${invocationPrefix}repo:review`, name: "Changes" }]
      }
      const prompt = "/changes $changes, /repo:review $repo:review. /release-notes"
      const offered = ["changes", "repo:review", "release-notes"]
      expect(expandCodevisorSkills(prompt, offered, native)).toBe(
        `/changes $changes, /repo:review $repo:review. \`release-notes\`\n\n<codevisor-skills>\n${NOTE}\n</codevisor-skills>`
      )
    }
  })

  it("leaves path components alone when the same skill also appears as a separate token", () => {
    const prompt = "🌿 read /release-notes/index.md and $release-notes/subdir then /release-notes."
    expect(expandCodevisorSkills(prompt, ["release-notes"], undefined)).toBe(
      `🌿 read /release-notes/index.md and $release-notes/subdir then \`release-notes\`.\n\n<codevisor-skills>\n${NOTE}\n</codevisor-skills>`
    )
  })

  it("delivers a native alias and a pasted path unchanged despite store collisions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codevisor-skills-"))
    tempDirs.push(dir)
    const skills = makeSkillStore({ dir })
    await skills.create({ description: "Review sources", name: "review" })
    await skills.create({ description: "Temporary work", name: "tmp" })
    const { agents, services } = await makeServices("server-a", { skillSource: skills })
    const server = await startWithApp({ ...services, skills })
    const folderPath = mkdtempSync(join(tmpdir(), "codevisor-alias-"))
    tempDirs.push(folderPath)
    const project = await run(services.db.createProject({ folderPath }))
    const session = await run(
      services.db.createSession({ harnessId: "codex", projectId: project.id })
    )
    await run(
      services.db.appendEvent("session.output", session.id, {
        sessionUpdate: "available_skills_update",
        invocationPrefix: "/",
        skills: [{ invocation: "/review", name: "Review" }]
      })
    )
    const text = "/review /tmp/file.swift"
    await jsonRequest(server, `/v1/sessions/${session.id}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text })
    })
    await waitFor(() => agents.prompts.length === 1)
    expect(agents.prompts[0]?.[1]).toBe(text)
  })

  it("sends the rewrite to the harness and keeps the user's text in the transcript", async () => {
    const skillsDir = mkdtempSync(join(tmpdir(), "codevisor-skills-"))
    tempDirs.push(skillsDir)
    const skills = makeSkillStore({ dir: skillsDir })
    await skills.create({ description: "Draft release notes", name: "release-notes" })
    const { agents, services } = await makeServices("server-a", { skillSource: skills })
    const server = await startWithApp({ ...services, skills })
    const folderPath = mkdtempSync(join(tmpdir(), "codevisor-prompt-skills-"))
    tempDirs.push(folderPath)
    const project = await run(services.db.createProject({ folderPath }))
    const session = await run(
      services.db.createSession({ harnessId: "codex", projectId: project.id })
    )

    await jsonRequest(server, `/v1/sessions/${session.id}/prompt`, {
      body: JSON.stringify({ text: "/release-notes for v2." }),
      method: "POST"
    })
    await waitFor(() => agents.prompts.length === 1)

    expect(agents.prompts[0]?.[1]).toBe(
      `\`release-notes\` for v2.\n\n<codevisor-skills>\n${NOTE}\n</codevisor-skills>`
    )
    const transcript = await jsonRequest(server, `/v1/sessions/${session.id}/transcript`)
    const items = itemsOf(field(transcript.body, "items"))
    expect(items[0]).toMatchObject({ role: "user", text: "/release-notes for v2." })
  })

  it("records the skills a harness reports while starting, once", async () => {
    const { services } = await makeServices("server-a")
    const server = await startWithApp(services)
    const folderPath = mkdtempSync(join(tmpdir(), "codevisor-native-skills-"))
    tempDirs.push(folderPath)
    const project = await run(services.db.createProject({ folderPath }))
    const session = await run(
      services.db.createSession({ harnessId: "codex", projectId: project.id })
    )

    for (let connect = 0; connect < 2; connect += 1) {
      const connected = await jsonRequest(server, `/v1/sessions/${session.id}/connect`, {
        method: "POST"
      })
      expect(connected.status).toBe(200)
    }

    const capabilities = await jsonRequest(
      server,
      `/v1/capabilities?cwd=${encodeURIComponent(folderPath)}`
    )
    expect(capabilities.body).toMatchObject({
      harnesses: [{ skills: { skills: [{ name: "review" }] } }]
    })
    const transcript = await jsonRequest(server, `/v1/sessions/${session.id}/transcript`)
    expect(transcript.body).toMatchObject({
      skills: {
        invocationPrefix: "/",
        skills: [{ invocation: "/review", name: "review", source: "builtin" }]
      }
    })
    expect(
      listSubjectEvents(services, session.id).filter(
        (event) => field(event.payload, "sessionUpdate") === "available_skills_update"
      )
    ).toHaveLength(1)
  })

  it("offers each chat the Codevisor skills its enabled tools allow", async () => {
    const skillsDir = mkdtempSync(join(tmpdir(), "codevisor-skills-"))
    tempDirs.push(skillsDir)
    const skills = makeSkillStore({ dir: skillsDir })
    await skills.create({ description: "Draft release notes", name: "release-notes" })
    const { services } = await makeServices("server-a", { skillSource: skills })
    const server = await startWithApp(services)
    const folderPath = mkdtempSync(join(tmpdir(), "codevisor-composer-skills-"))
    tempDirs.push(folderPath)
    const project = await run(services.db.createProject({ folderPath }))
    const offered = async () =>
      itemsOf(
        field(
          (await jsonRequest(server, `/v1/composer-skills?projectId=${project.id}`)).body,
          "skills"
        )
      ).map((skill) => field(skill, "name"))

    expect(await offered()).toEqual([
      "browser-use",
      "computer-use",
      "codevisor-agents",
      "release-notes"
    ])
    await services.mcp.setProjectEnabled(project.id, "computer", false)
    expect(await offered()).toEqual(["browser-use", "codevisor-agents", "release-notes"])

    const { mcp: _gateway, ...withoutGateway } = services
    const gatewayless = await startWithApp(withoutGateway)
    expect((await jsonRequest(gatewayless, "/v1/composer-skills?projectId=")).body).toEqual({
      skills: []
    })
  })
})
