import { randomUUID } from "node:crypto"

import { jsonRequest, start } from "@codevisor/server/src/test-support.js"
import { expect, it } from "vitest"

import { shaped } from "./reading.js"
import { temporaryHome } from "./stand-in-server.js"

interface Stored {
  readonly id: string
  readonly workspaceId?: string
}

interface Opened {
  readonly session: Stored
}

const openChat = async (
  server: Awaited<ReturnType<typeof start>>["server"],
  ids: { chat: string; project: string; workspace: string }
) => {
  const createdAt = "2026-01-01T00:00:00.000Z"
  return jsonRequest(server, `/v1/sessions/${ids.chat}/open`, {
    method: "POST",
    body: JSON.stringify({
      session: {
        id: ids.chat,
        projectId: ids.project,
        harnessId: "codex",
        title: "Dinner plans",
        origin: "codevisor",
        workspaceId: ids.workspace,
        createdAt,
        deferAgentSession: true
      },
      update: { title: "Dinner plans", titleIntent: "fallback", workspaceId: ids.workspace },
      transcriptLimit: 16
    })
  })
}

it("opens a chat whose client writes its ids in capitals", async () => {
  const { server } = await start()
  const project = randomUUID()
  await jsonRequest(server, "/v1/projects", {
    method: "POST",
    body: JSON.stringify({ id: project, name: "recipes", folderPath: temporaryHome() })
  })
  const ids = {
    chat: randomUUID().toUpperCase(),
    project: project.toUpperCase(),
    workspace: randomUUID().toUpperCase()
  }

  const first = await openChat(server, ids)
  const again = await openChat(server, ids)

  const stored = { id: ids.chat.toLowerCase(), workspaceId: ids.workspace.toLowerCase() }
  expect(shaped<Opened>(first.body).session).toMatchObject(stored)
  expect(shaped<Opened>(again.body).session).toMatchObject(stored)
})
