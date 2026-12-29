import { createServer } from "node:http"

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { afterEach, expect, it } from "vitest"

import {
  unavailableBrowserProvider,
  unavailableComputerProvider
} from "./mcp-automation-builtins.js"
import { isRecord } from "./mcp-guards.js"
import {
  cleanupMcpManagerTests,
  executeResultValue,
  listen,
  run,
  testManager
} from "./mcp-manager-test-support.js"

afterEach(cleanupMcpManagerTests)

it("gates iOS discovery and direct calls, and accepts only the requesting chat’s explicit choice", async () => {
  let enabled = true
  const { db, manager } = await testManager({
    makeBrowserProvider: () => unavailableBrowserProvider("unused"),
    makeComputerProvider: () => unavailableComputerProvider("unused"),
    ios: {
      enabled: async () => enabled,
      invoke: async (chat, request) => {
        if (request.action !== "distribute") throw new Error("Expected distribution")
        return chat.approve({
          id: request.buildId,
          header: "Upload",
          question: "Prepare download?",
          options: [{ label: "Upload" }, { label: "Cancel" }],
          allowsOther: false
        })
      }
    }
  })
  manager.setBaseUrl(await listen(createServer(manager.handleGatewayRequest)))
  const project = await run(db.createProject({ folderPath: "/tmp/ios-distribution-test" }))
  const session = await run(db.createSession({ harnessId: "codex", projectId: project.id }))
  let asked = Promise.withResolvers<string>()
  const gateway = await manager.issueGateway(session.id, project.id, (event) => {
    if (isRecord(event.payload) && event.payload.sessionUpdate === "question")
      asked.resolve(String(event.payload.questionId))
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
    for (const choice of ["Cancel", "Upload"]) {
      asked = Promise.withResolvers<string>()
      const result = distribute()
      const question = await asked.promise
      const answer = { outcome: "answered" as const, answers: { signed: { answers: [choice] } } }
      expect(await manager.answerQuestion("another", question, answer)).toBe(false)
      expect(await manager.answerQuestion(session.id, question, answer)).toBe(true)
      expect(executeResultValue(await result)).toBe(choice === "Upload")
    }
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
