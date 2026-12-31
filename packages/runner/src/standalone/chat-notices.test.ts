import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buffer } from "node:stream/consumers"

import { expect, it, onTestFinished } from "vitest"

import { chatNotifier } from "./chat-notices.js"
import type { makeRunnerFiles } from "./runner-files.js"
import type { sessionRequest } from "./session-routes.js"

const cloudId = "8CF59B01-732D-48A2-8A59-9917C08A4FB3"
const chat = {
  id: cloudId,
  projectId: "p",
  title: "Chat",
  harnessId: "codex",
  serverId: "sandbox",
  origin: "codevisor",
  createdAt: "now",
  sidebarState: "idle"
}

type Save = ReturnType<typeof makeRunnerFiles>["save"]

const setUp = (promptFails = false) => {
  const prompts: Array<unknown> = []
  const uploads: Array<string> = []
  const lines: Array<string> = []
  const request: ReturnType<typeof sessionRequest> = async (id, action, query, body) => {
    if (action === "navigation") return [chat]
    if (promptFails) throw new Error("Cloud is unreachable")
    prompts.push({ id, action, query, body })
    return undefined
  }
  const save: Save = async (content, name, mimeType) => {
    uploads.push((await buffer(content)).toString())
    const id = `file-${name}`
    return { id, name, mimeType, sizeBytes: 3, sha256: "hash", kind: "image", createdAt: "now" }
  }
  const log = (line: string) => void lines.push(line)
  const notify = chatNotifier({ projectId: "p", request, save, log })
  return { notify, prompts, uploads, lines }
}

const picture = () => {
  const folder = mkdtempSync(join(tmpdir(), "chat-notice-"))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, "shot.png")
  writeFileSync(path, "png")
  return { name: "shot.png", mimeType: "image/png", path }
}

it("steers an event with its pictures into the chat Cloud knows by that ID", async () => {
  const { notify, prompts, uploads } = setUp()

  await notify(cloudId.toLowerCase(), { id: "feed-1", text: "Look", files: [picture()] })

  expect(uploads).toEqual(["png"])
  expect(prompts).toEqual([
    {
      id: cloudId,
      action: "prompt",
      query: "?event=1",
      body: {
        messageId: "feed-1",
        text: "Look",
        delivery: "steer",
        attachments: [
          {
            fileId: "file-shot.png",
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 3,
            kind: "image"
          }
        ]
      }
    }
  ])
})

it("still delivers the text when a picture is gone", async () => {
  const { notify, prompts, lines } = setUp()
  const missing = { ...picture(), path: "/nowhere/shot.png" }

  await notify(cloudId, { id: "feed-1", text: "Look", files: [missing] })

  expect(prompts).toMatchObject([{ body: { text: "Look", attachments: [] } }])
  expect(lines).toEqual([expect.stringContaining("Could not attach shot.png")])
})

it("records a failed delivery instead of failing the caller", async () => {
  const { notify, lines } = setUp(true)

  await notify(cloudId, { id: "feed-1", text: "Look", files: [] })

  expect(lines).toEqual([expect.stringContaining("Cloud is unreachable")])
})
