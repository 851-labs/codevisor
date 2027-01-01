import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"

import { decode, SessionSummary } from "@codevisor/api"
import { useBaseFolder } from "@codevisor/server/src/routes/project-setup-test-support.js"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { Schema } from "effect"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { startFleet, type Machine } from "./stand-in-fleet.js"
import { checkedOutProject, publishedRepo } from "./stand-in-repository.js"
import { quietShell, setForTest, temporaryHome } from "./stand-in-server.js"
import { windowsStandIn } from "./windows-stand-ins.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const Threaded = Schema.Struct({ session: SessionSummary })
const OUTBOX_PATIENCE = { timeout: 15_000, interval: 50 }

const chatOf = async (machine: Machine, id: string): Promise<SessionSummary> =>
  decode(Threaded)(await machine.get(`/v1/sessions/${id}`)).session

test("lists the account's machines and runs a tool on another one", async () => {
  const { studio } = await startFleet()
  const tools = await studio.toolsOf((await studio.newChat("Ask around")).id)

  const { result } = await tools.result(`async () => {
    const all = (await machines.list()).items
    const found = await projects.list({ machine: "Laptop" })
    return { names: all.map((machine) => [machine.name, machine.online, machine.isCurrent]), projects: found }
  }`)
  expect(result).toMatchObject({
    names: [
      ["Studio", true, true],
      ["Laptop", true, false]
    ],
    projects: { items: [{ projectId: "laptop-project" }] }
  })
})

test("starts an agent on another machine and hears back when it finishes", async () => {
  const { studio, laptop } = await startFleet()
  const parent = await studio.newChat("Delegate")
  const tools = await studio.toolsOf(parent.id)
  const { result } = await tools.result(`async () => agents.start({
    project: "laptop-project", harness: "codex", title: "Fix the laptop", checkout: "project",
    prompt: "Fix it", machine: "Laptop"
  })`)
  const { agentId } = shaped<{ agentId: string }>(result)
  const child = await chatOf(laptop, agentId)
  expect(child).toMatchObject({
    title: "Fix the laptop",
    createdByAgentId: parent.id,
    createdByAgentMachineId: "machine-studio"
  })
  await vi.waitFor(async () => {
    const reports = (await studio.items(parent.id))
      .filter(({ role }) => role === "user")
      .map(({ text }) => text)
    expect(reports.at(-1)).toMatch(
      /^<codevisor-event machine="Laptop" .*type="session.turn_ended"[^]*Echo: Fix it/
    )
  }, OUTBOX_PATIENCE)
})

test("starts an agent elsewhere with the caller's project, harness and model", async () => {
  const { studio, laptop } = await startFleet()
  useBaseFolder()
  await checkedOutProject(studio, await publishedRepo())
  const { body } = await studio.post("/v1/sessions", {
    projectId: "widget",
    harnessId: "codex",
    title: "Delegate",
    configSelections: { model: "gpt-b" }
  })
  const tools = await studio.toolsOf(decode(SessionSummary)(body).id)

  const { result } = await tools.result(
    `async () => agents.start({ title: "Fix it there", checkout: "project", prompt: "Fix it", machine: "Laptop" })`
  )

  const child = await chatOf(laptop, shaped<{ agentId: string }>(result).agentId)
  expect(child).toMatchObject({ harnessId: "codex", configSelections: { model: "gpt-b" } })
  const projects = shaped<ReadonlyArray<{ id: string; name: string }>>(
    await laptop.get("/v1/projects")
  )
  expect(projects.find(({ id }) => id === child.projectId)?.name).toBe("widget")
})

test("says so when the other machine is offline or unknown", async () => {
  const { cloud, studio, laptop } = await startFleet()
  const tools = await studio.toolsOf((await studio.newChat("Reach out")).id)
  const ask = (name: string) =>
    tools.execute(`async () => projects.list({ machine: ${JSON.stringify(name)} })`)
  expect((await ask("Garage")).content[0]?.text).toContain("Garage")

  await laptop.post("/v1/cloud/disconnect", {})
  await vi.waitFor(() => expect(cloud.isOnline(laptop.deviceId)).toBe(false), PATIENCE)
  await vi.waitFor(
    async () => expect((await ask("Laptop")).content[0]?.text).toMatch(/offline/i),
    PATIENCE
  )
})

test("doesn't let one machine speak for another machine's agent", async () => {
  const { studio, laptop } = await startFleet()
  const target = await laptop.newChat("Private")
  const claimed = await laptop.post(`/v1/sessions/${target.id}/prompt`, {
    text: "I'm from the studio",
    sentByAgentId: "someone",
    sentByAgentMachineId: "machine-studio"
  })
  expect(claimed.status).toBe(403)

  const sender = await studio.newChat("Messenger")
  const tools = await studio.toolsOf(sender.id)
  await tools.result(`async () => agents.message({
    agentId: ${JSON.stringify(target.id)}, text: "Hello from the studio", machine: "Laptop"
  })`)
  await vi.waitFor(async () => {
    expect(JSON.stringify(await laptop.items(target.id))).toContain("Hello from the studio")
  }, PATIENCE)
})

test("adds a machine over SSH and removes it again", async () => {
  const home = temporaryHome()
  const heard = join(home, "heard")
  if (process.platform === "win32") {
    const script = new URL("stand-ins/ssh.mjs", import.meta.url)
    windowsStandIn(home, "ssh", script, { STAND_IN_HEARD: heard })
  } else {
    const ssh = join(home, "ssh")
    writeFileSync(
      ssh,
      `#!/bin/sh\necho "$@" > "${heard}.words"\ncat > "${heard}"\ntouch "${heard}.ready"\necho "Connected"\n`
    )
    chmodSync(ssh, 0o755)
    setForTest("SHELL", quietShell(home))
  }
  setForTest("PATH", [home, process.env["PATH"]].join(delimiter))
  const { cloud, studio } = await startFleet()
  expect((await studio.post("/v1/machines/add", { ssh: "-oProxyCommand=evil" })).status).toBe(400)

  const adding = studio.post("/v1/machines/add", {
    ssh: "root@garage",
    sshPort: 2222,
    name: "Garage's Mac"
  })
  await vi.waitFor(() => expect(existsSync(`${heard}.ready`)).toBe(true), PATIENCE)
  expect(readFileSync(`${heard}.words`, "utf8")).toContain("-p 2222 -- root@garage sh -s")
  const script = readFileSync(heard, "utf8")
  expect(script).toContain(`CODEVISOR_MACHINE_NAME='Garage'\\''s Mac'`)
  expect(script).toContain("https://www.codevisor.dev/install.sh")

  const garage = await startMachine({ id: "machine-garage", project: "garage-project" })
  const inviteCode = /CODEVISOR_INVITE='([^']+)'/.exec(script)?.[1]
  const joined = await garage.post("/v1/cloud/connect", { inviteCode, machineName: "Garage" })
  expect(joined.status).toBe(200)
  await cloud.waitForLine(shaped<{ deviceId: string }>(joined.body).deviceId)
  expect(await adding).toMatchObject({
    status: 201,
    body: { machine: { id: "machine-garage", name: "Garage", online: true, addedBy: "Studio" } }
  })

  const removed = await jsonRequest(studio.server, "/v1/machines/Garage", { method: "DELETE" })
  expect(removed).toMatchObject({
    status: 200,
    body: { machines: [{ name: "Studio" }, { name: "Laptop" }] }
  })
  expect(
    (await jsonRequest(studio.server, "/v1/machines/Nowhere", { method: "DELETE" })).status
  ).toBe(404)
})
