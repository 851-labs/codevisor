import { existsSync, mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { decode, SessionSummary } from "@codevisor/api"
import { type Secured } from "@codevisor/server/src/plugins/apps/plugin-app-route-support.js"
import { jsonRequest, tempDirs } from "@codevisor/server/src/test-support.js"
import { expect, vi } from "vitest"

import { override, shaped } from "./reading.js"
import { openTools, PATIENCE, type Gateway } from "./tool-machine.js"

export * from "@codevisor/server/src/plugins/apps/plugin-app-route-support.js"

const gatewayOf = async (setup: Secured, chat: string): Promise<Gateway> => {
  const { agents, server, authorized } = setup
  const load = agents.loadAgentSession
  let gateway: Gateway | undefined
  override(agents, {
    loadAgentSession: (...args) => {
      gateway = args[5]
      return load(...args)
    }
  })
  const body = JSON.stringify({ text: "hello" })
  await jsonRequest(server, `/v1/sessions/${chat}/prompt`, {
    method: "POST",
    headers: authorized,
    body
  })
  await vi.waitFor(() => expect(gateway).toBeDefined(), PATIENCE)
  await vi.waitFor(() => expect(agents.prompts).toHaveLength(1), PATIENCE)
  agents.prompts.splice(0)
  return gateway!
}

export const capturedView = async (
  setup: Secured,
  toolName = "show_alerts",
  args = '{ range: "1h" }'
): Promise<string> => {
  const { server, authorized, serverId } = setup
  const folderPath = mkdtempSync(join(tmpdir(), "codevisor-plugin-apps-"))
  tempDirs.push(folderPath)
  const post = async (path: string, body: object) =>
    (
      await jsonRequest(server, path, {
        method: "POST",
        headers: authorized,
        body: JSON.stringify(body)
      })
    ).body
  const project = shaped<{ id: string }>(await post("/v1/projects", { folderPath }))
  const { id: chat } = decode(SessionSummary)(
    await post("/v1/sessions", { harnessId: "codex", projectId: project.id, title: "Apps" })
  )
  const tools = await openTools(await gatewayOf(setup, chat))
  const known = viewsIn(setup)
  await tools.result(`async () => machines.current.tools["${serverId}.${toolName}"](${args})`)
  return viewsIn(setup).find((view) => !known.includes(view))!
}

const viewsIn = ({ services }: Secured): ReadonlyArray<string> => {
  const folder = join(dirname(services.attachments.root), "plugin-app-views")
  if (!existsSync(folder)) return []
  return readdirSync(folder).map((name) => basename(name, ".json"))
}
