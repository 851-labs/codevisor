import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

import {
  Bot as BotSchema,
  BotConversationPage,
  decode,
  FileMetadata,
  FLEET_BOT_IMPORT_PATH,
  Project,
  SessionSummary,
  type AttachmentRef,
  type Bot
} from "@codevisor/api"
import { decodeBot } from "@codevisor/server/src/routes/bot-test-support.js"
import { git, useBaseFolder } from "@codevisor/server/src/routes/project-setup-test-support.js"
import { run } from "@codevisor/server/src/test-support.js"
import { Schema } from "effect"
import { expect, test } from "vitest"

import { shaped } from "./reading.js"
import { callerFrom, startFleet, type Machine } from "./stand-in-fleet.js"
import { checkedOutProject, publishedRepo } from "./stand-in-repository.js"

const PIECE_BYTES = 4 * 1024 * 1024
const PERMISSIONS = 0o777

const botOn = async (machine: Machine, projectIds: ReadonlyArray<string>): Promise<Bot> => {
  const response = await machine.post("/v1/bots", {
    name: "Release Helper",
    symbolName: "sparkles",
    harnessId: "codex",
    projectIds
  })
  expect(response.status).toBe(201)
  return decodeBot(response.body)
}

const uploaded = async (machine: Machine, bytes: string): Promise<AttachmentRef> => {
  const response = await fetch(`${machine.server.url}/v1/files?name=shot.png`, {
    method: "POST",
    headers: { "content-type": "image/png" },
    body: bytes
  })
  const {
    id: fileId,
    name,
    mimeType,
    sizeBytes,
    kind
  } = decode(FileMetadata)(await response.json())
  return { fileId, name, mimeType, sizeBytes, kind }
}

const listBots = async (machine: Machine) =>
  decode(Schema.Array(BotSchema))(await machine.get("/v1/bots"))

const forkTo = (machine: Machine, source: Bot, body: Record<string, unknown>) =>
  machine.post(`/v1/bots/${source.id}/fork`, { harnessId: "codex", ...body })

const forkedOnto = async (
  machine: Machine,
  source: Bot,
  body: Record<string, unknown>
): Promise<Bot> => {
  const response = await forkTo(machine, source, body)
  expect(response, JSON.stringify(response.body)).toMatchObject({ status: 201 })
  return decodeBot(response.body)
}

test("clones a bot's projects onto the other machine and carries its notes, conversation, files and agents", async () => {
  const { studio, laptop } = await startFleet()
  useBaseFolder()
  await checkedOutProject(studio, await publishedRepo())
  const source = await botOn(studio, ["widget"])
  const db = studio.services.db
  writeFileSync(join(source.projects[0]!.path, "untracked"), "Checkout only")
  await run(db.updateBot(source.id, { about: "Coordinates releases." }))
  appendFileSync(join(source.rootPath, "AGENTS.md"), "\nPrefer squash merges.\n")
  const shot = await uploaded(studio, "PNG-BYTES")
  await run(db.appendBotMessage(source.sessionId, { sender: "user", text: "Ship it" }))
  await run(
    db.appendBotMessage(source.sessionId, {
      sender: "bot",
      text: "Here's the release",
      attachments: [shot]
    })
  )
  const started = await studio.post("/v1/sessions", {
    projectId: "studio-project",
    harnessId: "codex",
    title: "Fix the flaky test",
    workspaceId: "4b0c6d8e-2f1a-4e3b-8c5d-6e7f8a9b0c1d",
    createdByAgentId: source.sessionId
  })
  const agent = decode(SessionSummary)(started.body)

  const forked = await forkedOnto(studio, source, { toMachine: "laptop" })

  expect(forked).toMatchObject({
    serverId: "machine-laptop",
    about: "Coordinates releases.",
    name: "Release Helper (fork)"
  })
  expect((await listBots(laptop)).map(({ id }) => id)).toEqual([forked.id])
  expect((await listBots(studio)).map(({ id }) => id)).toEqual([source.id])
  expect(
    decode(Schema.Array(Project))(await laptop.get("/v1/projects")).map(({ name }) => name)
  ).toContain("widget")
  expect(forked.projects).toHaveLength(1)
  expect(existsSync(join(forked.projects[0]!.path, "untracked"))).toBe(false)
  expect(readFileSync(join(forked.rootPath, "AGENTS.md"), "utf8")).toContain(
    "Prefer squash merges."
  )

  const { messages } = decode(BotConversationPage)(
    await laptop.get(`/v1/sessions/${forked.sessionId}/conversation`)
  )
  expect(
    messages.map(({ sender, text, attachments }) => [sender, text, attachments?.[0]?.fileId])
  ).toEqual([
    ["user", "Ship it", undefined],
    ["bot", "Here's the release", shot.fileId]
  ])
  expect(await (await fetch(`${laptop.server.url}/v1/files/${shot.fileId}`)).text()).toBe(
    "PNG-BYTES"
  )

  const { session: moved } = shaped<{ session: object }>(
    await studio.get(`/v1/sessions/${agent.id}`)
  )
  expect(moved).toMatchObject({
    createdByAgentId: forked.sessionId,
    createdByAgentMachineId: "machine-laptop"
  })
  const [handoff] = await run(laptop.services.db.listPromptQueue(forked.sessionId))
  expect(handoff?.text).toContain(
    `Fix the flaky test (agentId \`${agent.id}\` on machine Studio): idle`
  )
})

test("carries large files, empty files, folders and executable scripts", async () => {
  const { studio } = await startFleet()
  const source = await botOn(studio, [])
  const report = Buffer.alloc(PIECE_BYTES + 1, 0xff)
  report[PIECE_BYTES] = 0
  mkdirSync(join(source.rootPath, "reports", "empty"), { recursive: true })
  writeFileSync(join(source.rootPath, "reports", "data.zip"), report)
  writeFileSync(join(source.rootPath, "reports", ".keep"), "")
  writeFileSync(join(source.rootPath, "run.sh"), "#!/bin/sh\n", { mode: 0o755 })
  for (let index = 0; index < 300; index++)
    writeFileSync(join(source.rootPath, "reports", `${index}.txt`), `${index}`)

  const { rootPath } = await forkedOnto(studio, source, { toMachine: "machine-laptop" })

  expect(readFileSync(join(rootPath, "reports", "data.zip")).equals(report)).toBe(true)
  expect(statSync(join(rootPath, "reports", ".keep")).size).toBe(0)
  expect(statSync(join(rootPath, "reports", "empty")).isDirectory()).toBe(true)
  const script = join(rootPath, "run.sh")
  expect(readFileSync(script, "utf8")).toBe("#!/bin/sh\n")
  expect(statSync(script).mode & PERMISSIONS).toBe(
    statSync(join(source.rootPath, "run.sh")).mode & PERMISSIONS
  )
  expect(readFileSync(join(rootPath, "reports", "299.txt"), "utf8")).toBe("299")
})

test("refuses unsafe paths, broken transfers and machines that aren't who they say", async () => {
  const { cloud, laptop } = await startFleet()
  const call = await callerFrom(cloud, laptop, "machine-garage")
  const send = (path: string, offset: number, token?: unknown, as?: string) =>
    call(
      FLEET_BOT_IMPORT_PATH,
      { action: "home", token, entries: [{ kind: "file", path, offset, data: "YQ==" }] },
      as
    )

  for (const path of ["../", "AGENTS.md", "agents.md/x", "/etc/passwd", ".", "a/../../b", "a\0b"]) {
    expect(await send(path, 0), path).toMatchObject({
      status: 422,
      body: { error: { message: "Invalid bot file path" } }
    })
  }
  expect((await send("report", 0, undefined, "machine-studio")).status).toBe(403)
  expect(await call(FLEET_BOT_IMPORT_PATH, { action: "steal" })).toMatchObject({
    status: 400,
    body: { error: { message: "Expected a bot import action" } }
  })

  const { status, body } = await send("report", 0)
  expect(status).toBe(200)
  const intruder = await callerFrom(cloud, laptop, "machine-attic")
  const stolen = await intruder(FLEET_BOT_IMPORT_PATH, {
    action: "home",
    token: body.result,
    entries: []
  })
  expect(stolen.status).toBe(409)
  expect((await send("report", 2, body.result)).status).toBe(422)
  expect((await send("report", 1, body.result)).status).toBe(409)
  expect(
    await call(FLEET_BOT_IMPORT_PATH, { action: "handoff", botId: "nobody", text: "Hi" })
  ).toMatchObject({ status: 404 })
  expect(await listBots(laptop)).toEqual([])
})

test("returns the same fork without overwriting its files when the request is sent again", async () => {
  const { studio, laptop } = await startFleet()
  useBaseFolder()
  await checkedOutProject(studio, await publishedRepo())
  const source = await botOn(studio, ["widget"])
  const wanted = { id: "6F1C2B3A-4D5E-4F60-8A7B-9C0D1E2F3A4B", toMachine: "Laptop" }
  writeFileSync(join(source.rootPath, "handoff.md"), "Original")

  const first = await forkedOnto(studio, source, wanted)
  writeFileSync(join(first.rootPath, "handoff.md"), "Edited")
  const again = await forkedOnto(studio, source, wanted)

  expect(again.id).toBe(first.id)
  expect(readFileSync(join(again.rootPath, "handoff.md"), "utf8")).toBe("Edited")
  expect(await listBots(laptop)).toHaveLength(1)
})

test("leaves no bot behind when a project can't be cloned there", async () => {
  const { studio, laptop } = await startFleet()
  useBaseFolder()
  await git(["init", "-b", "main"], studio.folder)
  await git(["commit", "--allow-empty", "-m", "init"], studio.folder)
  const plain = await botOn(studio, ["studio-project"])
  expect(await forkTo(studio, plain, { toMachine: "Laptop" })).toEqual({
    status: 422,
    body: { error: "Tools has no git remote, so it can't be cloned onto Laptop", code: "no_remote" }
  })

  const repoUrl = await publishedRepo()
  await checkedOutProject(studio, repoUrl)
  const source = await botOn(studio, ["widget"])
  rmSync(repoUrl.slice("file://".length), { recursive: true, force: true })
  expect(await forkTo(studio, source, { toMachine: "Laptop" })).toMatchObject({
    status: 422,
    body: { code: "invalid_url" }
  })
  expect(await listBots(laptop)).toEqual([])
})

test("forks at home when its own machine is named and says so when the machine isn't there", async () => {
  const { cloud, studio, laptop } = await startFleet()
  const source = await botOn(studio, [])

  expect((await forkedOnto(studio, source, { toMachine: "Studio" })).serverId).toBe(
    "machine-studio"
  )
  expect(await forkTo(studio, source, { toMachine: "Garage" })).toEqual({
    status: 404,
    body: { error: `No machine "Garage" on this account` }
  })
  cloud.cut(laptop.deviceId)
  await laptop.post("/v1/cloud/disconnect", {})
  expect((await forkTo(studio, source, { toMachine: "Laptop" })).status).toBe(503)
  expect(await listBots(studio)).toHaveLength(2)
})
