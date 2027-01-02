import { randomUUID } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { EventEnvelope } from "@codevisor/api"
import { finalizeAssistantMessage } from "@codevisor/chat-core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { makeEventFanout } from "../server.js"
import { makeServices, run, tempDirs } from "../test-support.js"
import { captureMarkdownFiles } from "./assistant-artifacts.js"
import { macChatStore } from "./mac-chat-store.js"
import { field } from "./response-test-support.js"
import { sessionEventSink } from "./session-events.js"

afterEach(() => {
  tempDirs.splice(0)
})

describe("assistant artifact promotion", () => {
  it("copies linked documents but leaves files that load their neighbours in place", async () => {
    const { services } = await makeServices("server-links")
    const folder = mkdtempSync(join(tmpdir(), "codevisor-artifacts-"))
    tempDirs.push(folder)
    const inPlace = ["report.html", "OLD.HTM", "scene.gltf", "mesh.obj"]
    for (const name of ["paper.pdf", ...inPlace]) writeFileSync(join(folder, name), name)
    const links = inPlace.map((name) => `[${name}](${name})`).join(" ")

    const captured = await captureMarkdownFiles(services, `[paper](paper.pdf) ${links}`, folder, [])

    expect(captured.attachments.map((file) => file.name)).toEqual(["paper.pdf"])
    expect(captured.markdown).toBe(
      `[paper](https://attachments.codevisor.invalid/${captured.attachments[0]!.fileId}?name=paper.pdf) ${links}`
    )
  })

  it("tells how large a picture is, and nothing about a file that only says it is one", async () => {
    const { services } = await makeServices("server-sizes")
    const folder = mkdtempSync(join(tmpdir(), "codevisor-artifacts-"))
    tempDirs.push(folder)
    const pixel =
      "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAcUlEQVR42u3XwQ3AIAwDQI/DTJ2pgzEEu5RvBQ+gQHBUSx7gPlFsXHeiCgT6IeiJ4Z1joMJRxw7UpMywsFXzwYTdmlETDDRDJregSU2/SaAloCWaTpNAApmAdPYeQXquHvsQY2Nk7NSMq4N0l2lKH0oG4NjhJBSedHwAAAAASUVORK5CYII="
    writeFileSync(join(folder, "wave.png"), Buffer.from(pixel, "base64"))
    writeFileSync(join(folder, "broken.png"), "not a picture")

    const captured = await captureMarkdownFiles(
      services,
      "![wave](wave.png) ![broken](broken.png)",
      folder,
      []
    )

    const sizes = captured.attachments.map(({ name, width, height }) => ({ name, width, height }))
    expect(sizes).toContainEqual({ name: "wave.png", width: 48, height: 32 })
    expect(sizes).toContainEqual({ name: "broken.png", width: undefined, height: undefined })
  })

  it("attaches referenced artifacts to the assistant item before the turn ends", async () => {
    const { services } = await makeServices("server-a")
    const fanout = await run(makeEventFanout)
    const published: Array<EventEnvelope> = []
    fanout.subscribe((event) => published.push(event))
    const folder = mkdtempSync(join(tmpdir(), "codevisor-artifacts-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const session = await run(
      services.db.createSession({
        projectId: project.id,
        harnessId: "codex",
        agentSessionId: "agent-artifacts"
      })
    )
    const stored = await services.attachments.put(Buffer.from("fake-png"))
    const image = (name: string) =>
      run(
        services.db.createDiskFile({
          id: randomUUID(),
          name,
          mimeType: "image/png",
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          kind: "image",
          createdAt: new Date().toISOString()
        })
      )
    const file = await image("browser-screenshot.png")
    const second = await image("floor-plan.png")
    const sink = sessionEventSink(services, fanout, "server-a", session.id)
    const markdown = `Here it is:\n\n![House](https://attachments.codevisor.invalid/${file.id})\n\n[Plan](https://attachments.codevisor.invalid/${second.id}) and ![House again](https://attachments.codevisor.invalid/${file.id})\n\nAlso https://attachments.codevisor.invalid/missing-id is unknown.`
    await sink({
      kind: "session.updated",
      subjectId: "agent-artifacts",
      payload: { initiatedBy: "user", turnId: "turn-1", turnState: "started" }
    })
    await sink({
      kind: "session.output",
      subjectId: "agent-artifacts",
      payload: {
        sessionUpdate: "agent_message_chunk",
        messageId: "msg-1",
        content: { type: "text", text: markdown }
      }
    })
    await sink({
      kind: "session.updated",
      subjectId: "agent-artifacts",
      payload: { initiatedBy: "user", turnId: "turn-1", turnState: "ended", stopReason: "end_turn" }
    })

    const finalized = published.find(
      (event) => event.kind === "session.output" && field(event.payload, "isFinalized") === true
    )
    expect(finalized?.payload).toMatchObject({
      text: markdown,
      messageId: "msg-1",
      attachments: [
        {
          fileId: file.id,
          name: "browser-screenshot.png",
          mimeType: "image/png",
          sizeBytes: stored.sizeBytes,
          kind: "image"
        },
        { fileId: second.id, name: "floor-plan.png" }
      ]
    })
    const ended = published.findIndex((event) => field(event.payload, "turnState") === "ended")
    expect(published.indexOf(finalized!)).toBeLessThan(ended)

    const page = await run(services.db.getTranscriptPage(session.id, undefined, 8))
    const item = page.items.find((candidate) => candidate.role === "assistant")
    expect(item).toMatchObject({
      text: markdown,
      isGenerating: false,
      attachments: [
        { fileId: file.id, kind: "image" },
        { fileId: second.id, kind: "image" }
      ]
    })
  })

  it("skips promotion when every referenced id is unknown", async () => {
    const { services } = await makeServices("server-c")
    const fanout = await run(makeEventFanout)
    const folder = mkdtempSync(join(tmpdir(), "codevisor-artifacts-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const session = await run(
      services.db.createSession({ projectId: project.id, harnessId: "codex" })
    )
    const sink = sessionEventSink(services, fanout, "server-c", session.id)
    await sink({
      kind: "session.updated",
      subjectId: "agent",
      payload: { initiatedBy: "user", turnId: "turn-1", turnState: "started" }
    })
    await sink({
      kind: "session.output",
      subjectId: "agent",
      payload: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "![x](https://attachments.codevisor.invalid/nope)" }
      }
    })
    await expect(
      macChatStore(services.db, fanout, session.id).together((writes) =>
        finalizeAssistantMessage(writes, "server-c")
      )
    ).resolves.toBe(false)
  })

  it("still ends the turn when promotion fails", async () => {
    const { services } = await makeServices("server-d")
    const fanout = await run(makeEventFanout)
    const published: Array<EventEnvelope> = []
    fanout.subscribe((event) => published.push(event))
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const folder = mkdtempSync(join(tmpdir(), "codevisor-artifacts-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const session = await run(
      services.db.createSession({ projectId: project.id, harnessId: "codex" })
    )
    for (const failure of [new Error("transcript unavailable"), "transcript unavailable"]) {
      const failing = {
        ...services,
        db: {
          ...services.db,
          getTranscriptPage: () => {
            throw failure
          }
        }
      }
      const sink = sessionEventSink(failing, fanout, "server-d", session.id)
      await sink({
        kind: "session.updated",
        subjectId: "agent",
        payload: {
          initiatedBy: "user",
          turnId: "turn-1",
          turnState: "ended",
          stopReason: "end_turn"
        }
      })
    }
    expect(errors).toHaveBeenCalledTimes(2)
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining("Assistant artifact promotion failed")
    )
    expect(published.filter((event) => field(event.payload, "turnState") === "ended")).toHaveLength(
      2
    )
    errors.mockRestore()
  })

  it("promotes a reply that streamed without a provider message id", async () => {
    const { services } = await makeServices("server-e")
    const fanout = await run(makeEventFanout)
    const published: Array<EventEnvelope> = []
    fanout.subscribe((event) => published.push(event))
    const folder = mkdtempSync(join(tmpdir(), "codevisor-artifacts-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const session = await run(
      services.db.createSession({ projectId: project.id, harnessId: "codex" })
    )
    const stored = await services.attachments.put(Buffer.from("png"))
    const file = await run(
      services.db.createDiskFile({
        id: randomUUID(),
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        kind: "image",
        createdAt: new Date().toISOString()
      })
    )
    const sink = sessionEventSink(services, fanout, "server-e", session.id)
    await sink({
      kind: "session.updated",
      subjectId: "agent",
      payload: { initiatedBy: "user", turnId: "turn-1", turnState: "started" }
    })
    await sink({
      kind: "session.output",
      subjectId: "agent",
      payload: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `![x](https://attachments.codevisor.invalid/${file.id})` }
      }
    })
    await sink({
      kind: "session.updated",
      subjectId: "agent",
      payload: { initiatedBy: "user", turnId: "turn-1", turnState: "ended", stopReason: "end_turn" }
    })
    const finalized = published.find((event) => field(event.payload, "isFinalized") === true)
    expect(finalized?.payload).toMatchObject({ attachments: [{ fileId: file.id }] })
    expect(finalized?.payload).toMatchObject({ messageId: expect.any(String), isFinalized: true })
  })
})
