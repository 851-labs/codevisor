import type { CloudMachinePresence, Sandbox } from "@codevisor/api"
import { expect, it } from "vitest"

import { makeFleetTickets, withTicket } from "../infra/fleet-tickets.js"
import type { MachineLink } from "../infra/machine-link.js"
import { wakeSandboxPeer } from "../infra/sandbox-peers.js"
import {
  presence,
  readyHarness,
  sandboxHarness,
  JOINED_SERVER,
  JOINED_DEVICE
} from "../infra/sandbox-test-support.js"
import { jsonRequest, makeServices, startWithApp } from "../test-support.js"
import { createBot, decodeBot, setUpWith } from "./bot-test-support.js"
import { postInvoke, resultOf } from "./fleet-test-support.js"
import type { CloudSandboxes } from "./sandboxes.js"

const device = "bot-device"
const guest = "bot-server"
const host = "host-server"
const owner = "host-device"
const origin = { machineId: guest, machineName: "Bot sandbox" }
const parent: Sandbox = {
  id: "parent",
  provider: "e2b",
  state: "ready",
  name: "Bot",
  projectId: "scratch",
  createdAt: new Date().toISOString(),
  profileId: "profile-1",
  deviceId: device,
  machineId: guest
}

const at = (serverId: string, deviceId: string, provider: string): CloudMachinePresence =>
  presence(deviceId, { serverId, ephemeral: { ownerDeviceId: owner, provider } })

const link = (callerId: string, invoke: MachineLink["invoke"]): MachineLink => ({
  invoke,
  list: async () => [],
  resolve: () => undefined,
  isGone: () => false,
  machineIdOf: () => callerId
})

const botServer = async (provider: string, machines: MachineLink, cloud?: CloudSandboxes) => {
  const tickets = makeFleetTickets()
  const running = await setUpWith(async () => {
    const made = await makeServices(guest)
    const harness = await sandboxHarness()
    const services = {
      ...made.services,
      machines,
      fleetTickets: tickets,
      sandboxes: {
        sandboxes: harness.machines,
        catalog: harness.catalog,
        ...(cloud === undefined ? {} : { cloud })
      }
    }
    const server = await startWithApp(services, undefined, {
      id: guest,
      cloud: {
        deviceId: () => device,
        state: () => "connected",
        managedBy: () => "external",
        connect: async () => device,
        disconnect: async () => ({ removedFromAccount: true }),
        machines: () => [
          at(guest, device, provider),
          presence(owner, { serverId: host }),
          at(JOINED_SERVER, JOINED_DEVICE, provider)
        ]
      }
    })
    return { ...made, services, server }
  })
  const bot = decodeBot(
    (await createBot(running, { projectIds: [], configSelections: { model: "gpt-6" } })).body
  )
  const start = (args: Record<string, unknown> = {}) =>
    jsonRequest(running.server, "/v1/agents", {
      method: "POST",
      body: JSON.stringify({
        callerAgentId: bot.sessionId,
        title: "Check",
        prompt: "Check it",
        ...args
      })
    })
  return { ...running, bot, start, tickets }
}

const cloudBot = async (listed: Sandbox[]) => {
  const posts: unknown[] = []
  const starts: string[] = []
  const running = await botServer(
    "e2b",
    link(host, async () => undefined),
    {
      awaitingHandoff: async () => [],
      restore: async () => undefined,
      exchange: async (method, path, body) => {
        if (method === "GET" && path === "/api/sandboxes") return { status: 200, body: listed }
        expect(path).toBe("/api/agents")
        posts.push(body)
        return { status: 202, body: { sandboxId: "child-" + posts.length } }
      },
      startAgentWhenReady: (id) => starts.push(id)
    }
  )
  return { ...running, posts, starts }
}

it("gives each default bot delegation its own sandbox on the bot's cloud profile", async () => {
  const { bot, start, posts, starts } = await cloudBot([
    { ...parent, deviceId: "other", profileId: "wrong" },
    parent
  ])
  expect((await start()).status).toBe(202)
  expect((await start({ checkout: "worktree", project: "repo" })).status).toBe(202)
  expect((await start({ checkout: "none", sandbox: "override" })).status).toBe(202)
  const creator = {
    callerAgentId: bot.sessionId,
    callerAgentMachineId: guest,
    harness: "codex",
    model: "gpt-6"
  }
  expect(posts).toMatchObject([
    { ...creator, sandbox: "profile-1", checkout: "none" },
    { ...creator, sandbox: "profile-1", project: "repo" },
    { ...creator, sandbox: "override", checkout: "none" }
  ])
  expect(posts[1]).not.toHaveProperty("checkout")
  expect(starts).toEqual(["child-1", "child-2", "child-3"])
})

it("does not fall back to starting inside the bot when its profile cannot be resolved", async () => {
  const { start, posts } = await cloudBot([])
  expect((await start({ checkout: "none" })).status).toBe(409)
  expect(posts).toEqual([])
})

it("asks the owning Mac to provision but launches from the bot so the child can reply to it", async () => {
  const harness = await sandboxHarness({ serverId: host, onCurl: readyHarness("codex") })
  const tickets = makeFleetTickets()
  const server = await startWithApp(
    {
      ...harness.services,
      machines: link(guest, async () => undefined),
      fleetTickets: tickets,
      sandboxes: { sandboxes: harness.machines, catalog: harness.catalog }
    },
    undefined,
    { id: host }
  )
  const launches: unknown[] = []
  const running = await botServer(
    "apple-container",
    link(host, async (machine, path, args, caller) => {
      if (machine === JOINED_SERVER) {
        launches.push({ path, args, caller })
        return { agentId: "child", workspaceId: "child-workspace" }
      }
      expect(machine).toBe(host)
      const body = { origin: caller, path, args }
      expect((await postInvoke(server.url, body)).status).toBe(403)
      const answer = await withTicket(
        tickets.callers,
        { deviceId: device, publicKey: "pk" },
        (ticket) => postInvoke(server.url, body, { "x-codevisor-fleet-caller": ticket })
      )
      expect(answer.status).toBe(200)
      return resultOf(answer.body)
    })
  )
  await harness.records.put({ ...parent, workspaceId: running.bot.workspaceId })
  harness.controls.answer = (path, args) =>
    path.startsWith("fleet.")
      ? (async () => {
          const answer = await withTicket(
            running.tickets.callers,
            { deviceId: owner, publicKey: "pk" },
            (ticket) =>
              postInvoke(
                running.server.url,
                { origin: { machineId: host, machineName: "Mac" }, path, args },
                { "x-codevisor-fleet-caller": ticket }
              )
          )
          return resultOf(answer.body)
        })()
      : undefined
  const response = await running.start({ checkout: "none" })
  await harness.machines.settled()
  expect(response.status).toBe(202)
  expect(response.body).toMatchObject({ sandboxId: "id-1", profileId: "profile-1" })
  expect(launches).toMatchObject([
    {
      path: "codevisor.agents.start",
      caller: { machineId: origin.machineId, sessionId: running.bot.sessionId },
      args: { checkout: "project", project: "remote-scratch", harness: "codex", prompt: "Check it" }
    }
  ])
  expect(await harness.machines.get("id-1")).toMatchObject({
    agentId: "child",
    workspaceId: "child-workspace"
  })
})

it("wakes only the paused parent when a child reports back across machines", async () => {
  const wakes: unknown[] = []
  const options = {
    serverId: JOINED_SERVER,
    machineName: () => "Child",
    link: link(host, async (id, path, args) => {
      wakes.push({ id, path, args })
    }),
    cloud: {
      machines: () => [
        at(guest, device, "e2b"),
        at("local", "mac-bot", "apple-container"),
        presence(owner, { serverId: host })
      ],
      deviceId: () => JOINED_DEVICE,
      removePeer: async () => undefined
    }
  }
  let power: Sandbox["power"] = "paused"
  const cloud = {
    exchange: async (method: string, path: string) => {
      if (method === "POST") wakes.push(path)
      return { status: 200, body: [{ ...parent, power }] }
    }
  }
  const harness = await sandboxHarness()
  await wakeSandboxPeer(options, cloud, harness.machines, guest)
  power = "waking"
  await wakeSandboxPeer(options, cloud, harness.machines, guest)
  await wakeSandboxPeer(options, cloud, harness.machines, host)
  await wakeSandboxPeer(options, cloud, harness.machines, "local")
  expect(wakes).toEqual([
    "/api/sandboxes/parent/wake",
    { id: host, path: "fleet.sandbox_agent", args: { action: "wake", machineId: "local" } }
  ])
})
