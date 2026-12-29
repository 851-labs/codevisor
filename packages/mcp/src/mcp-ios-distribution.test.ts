import { createServer } from "node:http"

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { afterEach, expect, it } from "vitest"

import {
  unavailableBrowserProvider,
  unavailableComputerProvider
} from "./mcp-automation-builtins.js"
import {
  cleanupMcpManagerTests,
  executeResultValue,
  listen,
  run,
  testManager
} from "./mcp-manager-test-support.js"

afterEach(cleanupMcpManagerTests)

it("posts the download to the calling chat without a pending question and gates all iOS calls", async () => {
  let enabled = true
  const build = { buildId: "signed", title: "Beacon", version: "1", expiresAt: 12345 }
  const { db, manager } = await testManager({
    makeBrowserProvider: () => unavailableBrowserProvider("unused"),
    makeComputerProvider: () => unavailableComputerProvider("unused"),
    ios: {
      enabled: async () => enabled,
      invoke: async (chat, request) => {
        if (request.action !== "distribute") throw new Error("Expected distribution")
        await chat.showBuild(build)
        return { outcome: "ready" }
      }
    }
  })
  manager.setBaseUrl(await listen(createServer(manager.handleGatewayRequest)))
  const project = await run(db.createProject({ folderPath: "/tmp/ios-distribution-test" }))
  const session = await run(db.createSession({ harnessId: "codex", projectId: project.id }))
  const events: Array<{ kind: string; subjectId: string; payload: unknown }> = []
  const gateway = await manager.issueGateway(session.id, project.id, (event) => {
    events.push({ kind: event.kind, subjectId: event.subjectId, payload: event.payload })
  })
  const client = new Client({ name: "ios-test", version: "1" })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(gateway.url), {
      requestInit: { headers: { authorization: "Bearer " + gateway.bearerToken } }
    })
  )
  try {
    const skill = () => client.callTool({ name: "skills", arguments: { name: "codevisor-ios" } })
    const execute = (code: string) =>
      client.callTool({ name: "execute", arguments: { description: "Check iOS", code } })
    const describe = () =>
      execute('async () => machines.current.tools.describe.tool({ path: "ios.distribute" })')
    const distribute = () => execute('async () => ios.distribute({ buildId: "signed" })')
    const inventory = async () =>
      (await client.listTools()).tools.find((tool) => tool.name === "skills")?.description
    expect(await inventory()).toContain("codevisor-ios")
    expect((await skill()).isError).not.toBe(true)
    expect((await describe()).isError).not.toBe(true)
    events.length = 0
    expect(executeResultValue(await distribute())).toEqual({ outcome: "ready" })
    const output = events.filter((event) => event.kind === "session.output")
    expect(output).toContainEqual({
      kind: "session.output",
      subjectId: session.id,
      payload: { sessionUpdate: "ios_build", build }
    })
    expect(output).not.toContainEqual(
      expect.objectContaining({ payload: expect.objectContaining({ sessionUpdate: "question" }) })
    )
    enabled = false
    await manager.refreshGatewayInventories()
    expect(await inventory()).not.toContain("codevisor-ios")
    expect((await describe()).isError).toBe(true)
    expect((await skill()).isError).toBe(true)
    expect((await distribute()).isError).toBe(true)
  } finally {
    await client.close()
  }
})
