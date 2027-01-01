import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const DAY = 86_400_000
const MACHINE = "select value from instance_meta where key = 'machine_id'"
const SERVER = "select server_id from events limit 1"
const LONG_CHATS = 6
const LONG_TURNS = 2_700
const TOOLS_IN_TURN = 11
const LONG_TURN_BYTES = 81_000
const ORDINARY_TURN_BYTES = 160_000
const WAITING_CALLS = 11_000
const GONE_MACHINES = 9
const WORDS =
  "the server reads every chat from disk and then a turn starts while tests run in folder build config route value error cache token layout panel sidebar merge branch review change small window result check query index table column update write close open late early first last".split(
    " "
  )

export async function fillDatabase({ load, database, home, repositories, size, share, say }) {
  const { makeDatabase } = await load("@codevisor/db")
  const { Effect } = await load("effect")
  const { default: Sqlite } = await load("better-sqlite3")
  const sqlite = capture(Sqlite)
  const probe = new Sqlite(database)
  const machine = probe.prepare(MACHINE).get()
  const servers = probe.prepare(SERVER).get()
  probe.close()
  sqlite.forget()
  const serverId = servers?.server_id ?? `machine-${machine.value}`
  const db = await Effect.runPromise(makeDatabase({ filename: database, serverId }))
  sqlite.batch()
  const run = (effect) => Effect.runPromise(effect)
  const random = makeRandom(7)
  const time = travel()
  const writer = makeWriter({ db, run, random, time, serverId })

  const projects = []
  for (const folderPath of repositories) projects.push(await run(db.createProject({ folderPath })))

  const longChats = Math.min(LONG_CHATS, share(LONG_CHATS))
  const ordinaryTurns = ordinaryTurnsFor(size, longChats)
  for (let at = 0; at < size.chats + share(60); at += 1) {
    const isArchived = at < size.chats
    time.to(Date.now() - (isArchived ? 2 + random.below(26) : random.below(2)) * DAY)
    const turns =
      at < longChats ? LONG_TURNS : Math.max(1, Math.round(ordinaryTurns * random.skewed()))
    await writer.chat({ project: projects[at % projects.length], turns, at, isArchived })
    if (at % 100 === 0) {
      sqlite.batch()
      say(`${at} chats, ${(sqlite.bytes() / 1e9).toFixed(2)} GB`)
    }
  }
  time.back()
  await writer.calls(share(WAITING_CALLS))
  if (db.recordFeedPost !== undefined) await writer.feed(share(900))
  await writer.bots({ projects, home, count: 7 })
  sqlite.finish()
  return projects
}

const ordinaryTurnsFor = ({ bytes, chats }, longChats) =>
  Math.max(1, (bytes - longChats * LONG_TURNS * LONG_TURN_BYTES) / chats / ORDINARY_TURN_BYTES)

function makeWriter({ db, run, random, time, serverId }) {
  const say = (chat, kind, payload) => run(db.appendEvent(kind, chat, { ...payload, serverId }))

  const chat = async ({ project, turns, at, isArchived }) => {
    const workspaceId = randomUUID()
    const name = `${random.words(3)} ${at}`
    await run(
      db.upsertWorkspace({
        id: workspaceId,
        projectId: project.id,
        name,
        hasCustomName: true,
        rootDirectory: project.folderPath,
        isArchived: false
      })
    )
    const session = await run(
      db.createSession({
        projectId: project.id,
        workspaceId,
        harnessId: at % 3 === 0 ? "codex" : "claude-code",
        agentSessionId: randomUUID(),
        title: name
      })
    )
    await run(
      db.upsertWorkspacePane(workspaceId, {
        providerId: "codevisor",
        paneType: "chat",
        title: name,
        resourceKind: "session",
        resourceId: session.id
      })
    )
    for (let turn = 0; turn < turns; turn += 1) await writeTurn(session.id, turn)
    await run(db.markSessionRead(session.id, 1_000_000)).catch(() => undefined)
    if (isArchived) await run(db.updateWorkspace(workspaceId, { isArchived: true }))
  }

  const writeTurn = async (id, turn) => {
    const turnId = `turn-${turn}`
    await say(id, "session.output", {
      role: "user",
      messageId: randomUUID(),
      sentAt: new Date().toISOString(),
      text: random.words(20 + random.below(120))
    })
    await say(id, "session.updated", { initiatedBy: "user", turnId, turnState: "started" })
    const tools = turn % 9 === 0 ? 2 * TOOLS_IN_TURN : random.below(2 * TOOLS_IN_TURN)
    for (let tool = 0; tool < tools; tool += 1) {
      time.pass(4_000)
      await writeTool(id, tool)
      if (tool % 4 === 0) await writeText(id, "commentary", 30)
    }
    await writeText(id, "final", 150 + random.below(500))
    await say(id, "session.updated", {
      sessionUpdate: "usage_update",
      used: 10_000 + turn * 90,
      size: 200_000,
      inputTokens: turn * 900,
      outputTokens: turn * 300,
      totalTokens: turn * 1_200
    })
    await say(id, "session.updated", {
      initiatedBy: "user",
      turnId,
      turnState: "ended",
      stopReason: "end_turn"
    })
  }

  const writeTool = async (id, tool) => {
    const call = {
      sessionUpdate: "tool_call",
      toolCallId: randomUUID(),
      title: `Run ${random.words(4)}`,
      kind: tool % 3 === 0 ? "read" : "execute",
      rawInput: { command: random.words(30), description: random.words(6) }
    }
    await say(id, "session.output", { ...call, status: "in_progress" })
    await say(id, "session.output", {
      ...call,
      sessionUpdate: "tool_call_update",
      status: "completed",
      exitCode: 0,
      rawOutput: { output: random.words(Math.round(560 * random.skewed())) }
    })
  }

  const writeText = async (id, phase, words) => {
    const messageId = randomUUID()
    for (let part = 0; part < 3; part += 1) {
      await say(id, "session.output", {
        sessionUpdate: "agent_message_chunk",
        messageId,
        phase,
        content: { type: "text", text: `${random.words(Math.ceil(words / 3))} ` }
      })
    }
  }

  const calls = async (count) => {
    const machines = Array.from({ length: GONE_MACHINES + 2 }, () => `machine-${randomUUID()}`)
    for (let at = 0; at < count; at += 1) {
      await run(
        db.enqueueFleetMessage({
          id: randomUUID(),
          machineId: machines[at % machines.length],
          ...waitingCall(at),
          origin: { machineId: serverId, machineName: "Heavy" },
          createdAt: new Date(Date.now() - random.below(6) * DAY).toISOString()
        })
      )
    }
  }

  const waitingCall = (at) => {
    if (at % 5 === 0) return { path: "fleet.agents_archived", args: { agentIds: [randomUUID()] } }
    if (at % 5 === 1) return { path: "fleet.session_event", args: { text: random.words(80) } }
    const bot = { botId: randomUUID(), name: random.words(2), about: random.words(60) }
    return { path: "fleet.bots", args: { bots: [bot] } }
  }

  const feed = async (count) => {
    for (let at = 0; at < count; at += 1) {
      const id = randomUUID()
      const createdAt = new Date(Date.now() - (count - at) * 600_000).toISOString()
      const author = { kind: "user", name: "Sample" }
      await run(
        db.recordFeedPost({
          id,
          rootId: id,
          author,
          text: random.words(60),
          createdAt,
          media: [],
          mentions: []
        })
      )
    }
  }

  const bots = async ({ projects, home, count }) => {
    for (let at = 0; at < count; at += 1) {
      const slug = `helper-${at + 1}`
      const rootPath = join(home, "codevisor/bots", slug)
      mkdirSync(rootPath, { recursive: true })
      writeFileSync(join(rootPath, "AGENTS.md"), `# Helper ${at + 1}\n\n${random.words(200)}\n`)
      const project = await run(
        db.createProject({ folderPath: rootPath, name: `Helper ${at + 1}` })
      )
      const workspace = await run(
        db.upsertWorkspace({
          id: randomUUID(),
          projectId: project.id,
          name: `Helper ${at + 1}`,
          hasCustomName: true,
          rootDirectory: rootPath,
          isArchived: false
        })
      )
      const session = await run(
        db.createSession({
          projectId: project.id,
          workspaceId: workspace.id,
          harnessId: "claude-code",
          agentSessionId: randomUUID(),
          title: `Helper ${at + 1}`
        })
      )
      for (let turn = 0; turn < 40; turn += 1) await writeTurn(session.id, turn)
      await run(
        db.createBot({
          id: randomUUID(),
          name: `Helper ${at + 1}`,
          about: random.words(12),
          symbolName: "person",
          mascot: { color: "sunny", hat: "none", eyewear: "none" },
          slug,
          projectId: project.id,
          sessionId: session.id,
          workspaceId: workspace.id,
          projects: [{ projectId: projects[at].id, folderName: `app-${at}`, branch: "main" }]
        })
      )
    }
  }

  return { chat, calls, feed, bots }
}

function capture(Sqlite) {
  const { exec } = Sqlite.prototype
  let known
  Sqlite.prototype.exec = function (text) {
    known = this
    return exec.call(this, text)
  }
  const { pragma } = Sqlite.prototype
  Sqlite.prototype.pragma = function (...words) {
    known = this
    return pragma.apply(this, words)
  }
  const commit = () => {
    if (known.inTransaction) exec.call(known, "commit")
  }
  return {
    forget: () => (known = undefined),
    batch: () => {
      commit()
      exec.call(known, "begin immediate")
    },
    bytes: () =>
      pragma.call(known, "page_count", { simple: true }) *
      pragma.call(known, "page_size", { simple: true }),
    finish: () => {
      commit()
      pragma.call(known, "wal_checkpoint(truncate)")
      known.close()
    }
  }
}

function travel() {
  const Real = Date
  let offset = 0
  globalThis.Date = class extends Real {
    constructor(...words) {
      super(...(words.length === 0 ? [Real.now() + offset] : words))
    }
    static now() {
      return Real.now() + offset
    }
  }
  return {
    to: (moment) => (offset += moment - Date.now()),
    pass: (span) => (offset += span),
    back: () => (globalThis.Date = Real)
  }
}

function makeRandom(seed) {
  let state = seed
  const next = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 2 ** 32
  }
  return {
    below: (limit) => Math.floor(next() * limit),
    skewed: () => Math.exp((next() + next() + next() - 1.5) * 1.9) * 0.68,
    words: (count) => {
      let text = ""
      for (let at = 0; at < count; at += 1) text += `${WORDS[Math.floor(next() * WORDS.length)]} `
      return text.trimEnd()
    }
  }
}
