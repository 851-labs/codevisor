import { createServer } from "node:http"

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { afterEach, expect, it } from "vitest"

import {
  unavailableBrowserProvider,
  unavailableComputerProvider
} from "./mcp-automation-builtins.js"
import { cleanupMcpManagerTests, listen, run, testManager } from "./mcp-manager-test-support.js"

afterEach(cleanupMcpManagerTests)

it("offers chats the feed only while it is turned on", async () => {
  let enabled = true
  const { db, manager } = await testManager({
    makeBrowserProvider: () => unavailableBrowserProvider("unused"),
    makeComputerProvider: () => unavailableComputerProvider("unused"),
    feed: { enabled: async () => enabled }
  })
  manager.setBaseUrl(await listen(createServer(manager.handleGatewayRequest)))
  const project = await run(db.createProject({ folderPath: "/tmp/feed-gate-test" }))
  const session = await run(db.createSession({ harnessId: "codex", projectId: project.id }))
  const gateway = await manager.issueGateway(session.id, project.id, () => undefined)
  const client = new Client({ name: "feed-test", version: "1" })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(gateway.url), {
      requestInit: { headers: { authorization: "Bearer " + gateway.bearerToken } }
    })
  )
  const execute = (code: string) =>
    client.callTool({ name: "execute", arguments: { description: "Check the feed", code } })
  const offered = async () => {
    const { tools } = await client.listTools()
    const descriptionOf = (name: string) => tools.find((tool) => tool.name === name)?.description
    const skill = await client.callTool({ name: "skills", arguments: { name: "codevisor-feed" } })
    const tool = await execute(
      'async () => machines.current.tools.describe.tool({ path: "feed.post" })'
    )
    return {
      mentioned: descriptionOf("execute")?.includes("- Feed: "),
      listed: descriptionOf("skills")?.includes("codevisor-feed"),
      skill: skill.isError !== true,
      tool: tool.isError !== true
    }
  }

  try {
    const whileOn = await offered()
    enabled = false
    await manager.refreshGatewayInventories()
    const whileOff = await offered()
    const post = await execute('async () => feed.post({ text: "Hi" })')

    expect(whileOn).toEqual({ mentioned: true, listed: true, skill: true, tool: true })
    expect(whileOff).toEqual({ mentioned: false, listed: false, skill: false, tool: false })
    expect(JSON.stringify(post)).toContain("The feed is turned off.")
  } finally {
    await client.close()
  }
})
