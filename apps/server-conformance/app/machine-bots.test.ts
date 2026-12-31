import { readFileSync } from "node:fs"
import { join } from "node:path"

import { decode, Thread, type Bot } from "@codevisor/api"
import { createBot, decodeBot } from "@codevisor/server/src/routes/bot-test-support.js"
import { jsonRequest, run } from "@codevisor/server/src/test-support.js"
import { Schema } from "effect"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { SESSION_TOKEN, type StandInCloud } from "./stand-in-cloud.js"
import { startFleet, type Machine } from "./stand-in-fleet.js"
import { PATIENCE } from "./tool-machine.js"

const SLOW = { timeout: 15_000, interval: 50 }

const ThreadTexts = Schema.Struct({
  messages: Schema.Array(Schema.Struct({ text: Schema.String }))
})

const botOn = async (machine: Machine, name: string) =>
  decodeBot((await createBot(machine, { name, projectIds: [] })).body)

const startBots = async () => {
  const fleet = await startFleet()
  const release = await botOn(fleet.studio, "Release")
  const triage = await botOn(fleet.laptop, "Triage")
  return { ...fleet, release, triage }
}

const threadsOf = async (machine: Machine, bot: string) =>
  decode(Schema.Array(Thread))(await machine.get(`/v1/bots/${bot}/threads`))

const textsIn = async (machine: Machine, thread: string) =>
  decode(ThreadTexts)(await machine.get(`/v1/threads/${thread}/messages`)).messages.map(
    ({ text }) => text
  )

const heardBy = (machine: Machine): ReadonlyArray<string> =>
  machine.agents.prompts.map(([, input]) => (typeof input === "string" ? input : input.text))

const delivered = (machine: Machine, text: string): Promise<string> =>
  vi.waitFor(() => {
    const heard = heardBy(machine).find((prompt) => prompt.includes(text))
    if (heard === undefined) throw new Error(`${machine.name} hasn't heard "${text}" yet`)
    return heard
  }, SLOW)

const messageBot = async (sender: Machine, chat: string, bot: string, text: string) => {
  const tools = await sender.toolsOf(chat)
  return tools.execute(
    `async () => bots.message(${JSON.stringify({ botId: bot, text, machine: "Laptop" })})`
  )
}

const disconnect = async (cloud: StandInCloud, machine: Machine) => {
  await machine.post("/v1/cloud/disconnect", {})
  await vi.waitFor(() => expect(cloud.isOnline(machine.deviceId)).toBe(false), PATIENCE)
}

test("bots on two machines share a thread, with a copy on each", async () => {
  const { studio, laptop, release, triage } = await startBots()

  const sent = await messageBot(studio, release.sessionId, triage.id, "Is the build green?")

  expect(sent.isError).not.toBe(true)
  const question = await delivered(laptop, "Is the build green?")
  const thread = /threadId="([^"]+)"/.exec(question)?.[1] ?? ""
  expect(question).toBe(
    `<codevisor-event type="thread.message" threadId="${thread}" from="bot" botId="${release.id}" machineId="machine-studio" name="Release">\nIs the build green?\n</codevisor-event>`
  )
  expect(await threadsOf(laptop, triage.id)).toMatchObject([
    {
      threadId: thread,
      participants: [
        { kind: "bot", name: "Release", botId: release.id, machineId: "machine-studio" },
        { kind: "bot", name: "Triage", botId: triage.id }
      ]
    }
  ])

  await laptop.post(`/v1/sessions/${triage.sessionId}/messages`, {
    text: "Yes.",
    threadId: thread
  })
  expect(await delivered(studio, "Yes.")).toContain(
    `from="bot" botId="${triage.id}" machineId="machine-laptop" name="Triage"`
  )
  await studio.post(`/v1/sessions/${release.sessionId}/messages`, {
    text: "Shipping.",
    threadId: thread
  })
  await delivered(laptop, "Shipping.")

  for (const machine of [studio, laptop]) {
    await vi.waitFor(async () => {
      expect(await textsIn(machine, thread)).toEqual(["Is the build green?", "Yes.", "Shipping."])
    }, SLOW)
  }
  expect(heardBy(studio).filter((text) => text.includes("Is the build green?"))).toEqual([])
})

test("an agent messages a bot on another machine and hears back", async () => {
  const { studio, laptop, triage } = await startBots()
  const agent = await studio.newChat("Fix login")

  await messageBot(studio, agent.id, triage.id, "Login is fixed.")

  expect(await delivered(laptop, "Login is fixed.")).toContain(
    `from="agent" agentId="${agent.id}" machineId="machine-studio" name="Fix login"`
  )
  const [thread] = await threadsOf(laptop, triage.id)
  await laptop.post(`/v1/sessions/${triage.sessionId}/messages`, {
    text: "Thanks.",
    threadId: thread?.threadId
  })
  expect(await delivered(studio, "Thanks.")).toContain(
    `from="bot" botId="${triage.id}" machineId="machine-laptop" name="Triage"`
  )
})

test("a bot's reply waits while the other machine is away", async () => {
  const { cloud, studio, laptop, release, triage } = await startBots()
  await messageBot(studio, release.sessionId, triage.id, "Is the build green?")
  await delivered(laptop, "Is the build green?")
  const [thread] = await threadsOf(laptop, triage.id)
  const waiting = async () => (await run(laptop.services.db.listFleetMessages)).length
  await vi.waitFor(async () => expect(await waiting()).toBe(0), SLOW)
  await disconnect(cloud, studio)

  await laptop.post(`/v1/sessions/${triage.sessionId}/messages`, {
    text: "Are you there?",
    threadId: thread?.threadId
  })
  await vi.waitFor(async () => expect(await waiting()).toBe(1), SLOW)

  const { body } = await studio.post("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN,
    machineName: "Studio"
  })
  await cloud.waitForLine(shaped<{ deviceId: string }>(body).deviceId)
  await delivered(studio, "Are you there?")
  await vi.waitFor(async () => expect(await waiting()).toBe(0), SLOW)
})

const instructionsOf = (bot: Bot) => readFileSync(join(bot.rootPath, "AGENTS.md"), "utf8")

test("a bot's instructions list the bots on the user's other machines", async () => {
  const { studio, laptop, release, triage } = await startBots()
  const onLaptop = (about: string) => `(botId \`${triage.id}\`, on machine \`Laptop\`): ${about}`

  await laptop.put(`/v1/sessions/${triage.sessionId}/bot/about`, { about: "Sorts new issues." })
  await vi.waitFor(() => {
    expect(instructionsOf(release)).toContain(`- Triage ${onLaptop("Sorts new issues.")}`)
  }, SLOW)

  const removed = await jsonRequest(laptop.server, `/v1/bots/${triage.id}`, { method: "DELETE" })
  expect(removed.status).toBeLessThan(300)
  await vi.waitFor(() => expect(instructionsOf(release)).not.toContain(triage.id), SLOW)
  expect(await studio.get("/v1/bots")).toHaveLength(1)
})

const Agent = Schema.Struct({ agentId: Schema.String })

const startElsewhere = async (machine: Machine, chat: string, prompt: string) => {
  const tools = await machine.toolsOf(chat)
  const { result } = await tools.result(`async () => agents.start({
    project: "laptop-project", harness: "codex", title: "Fix the laptop", checkout: "project",
    prompt: ${JSON.stringify(prompt)}, machine: "Laptop"
  })`)
  return decode(Agent)(result).agentId
}

const isArchived = async (machine: Machine, chat: string) =>
  (await run(machine.services.db.getSessionSummary(chat))).isArchived === true

test("archiving a chat archives the agents it started on another machine", async () => {
  const { studio, laptop } = await startFleet()
  const parent = await studio.newChat("Delegate")
  const child = await startElsewhere(studio, parent.id, "Fix it")
  const bystander = await laptop.newChat("Private")

  await studio.post(`/v1/agents/${parent.id}/archive`, {})

  await vi.waitFor(async () => expect(await isArchived(laptop, child)).toBe(true), SLOW)
  expect(await isArchived(laptop, bystander.id)).toBe(false)
})
