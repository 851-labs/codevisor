import { expect, it } from "vitest"

import { field } from "../../src/sandboxes/sandbox-reach.ts"
import {
  fakeSandboxWorld,
  readySandbox,
  type FakeSandboxWorld,
  type ListedAgent
} from "./sandbox-test-support.ts"

const parent = { createdByAgentId: "parent-agent", createdByAgentMachineId: "machine-mac" }
const label = "codevisor-sandbox"

const childAgent = (listed: Partial<ListedAgent> = {}): ListedAgent => ({
  agentId: "child",
  state: "idle",
  updatedAt: "2026-12-07T12:00:00.000Z",
  ...listed
})

const createdWorkspaces = (world: FakeSandboxWorld) =>
  world.calls.filter((call) => field(call.body, "path") === "codevisor.workspaces.upsert")

const deletedWorkspaces = (world: FakeSandboxWorld) =>
  world.calls.filter((call) => call.method === "DELETE").map((call) => call.path)

const sandboxOfChild = async () => {
  const world = await fakeSandboxWorld()
  const { id } = await readySandbox(world, parent)
  world.agents = [childAgent()]
  await world.manager.recordAgent(id, "machine-mac", { agentId: "child" })
  return { world, id }
}

it.each([
  ["another agent asked for", parent, undefined],
  ["nobody owns", {}, "ws-1"]
])("creates no workspace beside the agent %s", async (_case, creator, workspaceId) => {
  const world = await fakeSandboxWorld()

  const sandbox = await readySandbox(world, creator)

  expect(sandbox.state).toBe("ready")
  expect(createdWorkspaces(world)).toEqual([])
  expect(sandbox.workspaceId).toBe(workspaceId)
})

it("keeps a child agent's sandbox until that agent is archived", async () => {
  const { world, id } = await sandboxOfChild()

  await world.manager.tend()
  expect((await world.deps.records.existing(id)).state).toBe("ready")

  world.agents = [childAgent({ archived: true })]
  await world.manager.tend()
  expect((await world.deps.records.existing(id)).state).toBe("archived")
  expect(world.provider.machines.size).toBe(0)
})

it("follows a child agent into the workspace it moves to", async () => {
  const { world, id } = await sandboxOfChild()

  world.agents = [childAgent({ workspaceId: "WS-OWN" })]
  world.workspaces = [{ id: "ws-own", isArchived: false }]
  await world.manager.tend()
  expect(await world.deps.records.existing(id)).toMatchObject({
    state: "ready",
    workspaceId: "ws-own"
  })

  world.workspaces = [{ id: "ws-own", isArchived: true }]
  await world.manager.tend()
  expect((await world.deps.records.existing(id)).state).toBe("archived")
})

const sandboxWithSpareWorkspace = async (isArchived: boolean) => {
  const { world, id } = await sandboxOfChild()
  const { defersWorkspace: _deferred, ...older } = await world.deps.records.existing(id)
  await world.deps.records.put({ ...older, workspaceId: "ws-spare" })
  world.workspaces = [{ id: "WS-SPARE", isArchived, labels: { [label]: id } }]
  return { world, id }
}

it.each([["open", false] as const, ["archived", true] as const])(
  "removes the %s empty workspace an older sandbox has beside its child agent, and keeps the sandbox",
  async (_state, isArchived) => {
    const { world, id } = await sandboxWithSpareWorkspace(isArchived)

    await world.manager.tend()
    await world.manager.tend()

    const sandbox = await world.deps.records.existing(id)
    expect(deletedWorkspaces(world)).toEqual(["/v1/workspaces/WS-SPARE"])
    expect(sandbox.state).toBe("ready")
    expect(sandbox.workspaceId).toBeUndefined()
  }
)

it.each([
  ["a chat", { agents: [childAgent({ agentId: "other", workspaceId: "ws-spare" })], panes: [] }],
  ["a terminal", { agents: [], panes: [{ workspaceId: "ws-spare", resourceKind: "terminal" }] }]
])("leaves that workspace alone once it holds %s", async (_content, { agents, panes }) => {
  const { world, id } = await sandboxWithSpareWorkspace(false)
  world.agents.push(...agents)
  world.panes = panes

  await world.manager.tend()

  expect(deletedWorkspaces(world)).toEqual([])
  expect((await world.deps.records.existing(id)).workspaceId).toBe("ws-spare")
})
