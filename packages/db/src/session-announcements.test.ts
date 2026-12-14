import { describe, expect, it, onTestFinished } from "vitest"

import { makeDatabase } from "./index.js"
import { run } from "./test-support.js"

const fixture = async () => {
  const db = await run(makeDatabase({ filename: ":memory:", serverId: "local" }))
  onTestFinished(() => run(db.close))
  const project = await run(db.createProject({ folderPath: "/tmp/session-announcements" }))
  const chat = async () =>
    (await run(db.createSession({ projectId: project.id, harnessId: "codex" }))).id
  const session = await chat()
  return {
    db,
    chat,
    session,
    append: (
      kind: "session.error" | "session.output" | "session.attention.updated",
      payload: unknown
    ) => run(db.appendEvent(kind, session, payload)),
    pending: async (sessionId = session) =>
      (await run(db.listSessionAnnouncements(sessionId))).map(({ id: _id, ...rest }) => rest)
  }
}

describe("what a chat still has to tell the agents watching it", () => {
  it("records errors and messages from the user, in order", async () => {
    const { append, pending } = await fixture()
    await append("session.output", { role: "user", text: "hello" })
    await append("session.error", { message: "boom" })
    await append("session.output", { role: "user", text: "from a bot", sentByAgentId: "bot" })
    await append("session.output", { role: "user", text: "a notice", origin: "event" })
    await append("session.output", { role: "user", text: "system", origin: "system" })
    await append("session.output", { role: "user" })
    await append("session.output", { role: "assistant", text: "reply" })

    expect(await pending()).toEqual([
      { type: "user_message", text: "hello" },
      { type: "errored", message: "boom" },
      { type: "user_message", text: "" }
    ])
  })

  it("announces a wait for the user once per kind, again after it clears", async () => {
    const { append, pending } = await fixture()
    await append("session.attention.updated", { actionRequiredKind: "question" })
    await append("session.attention.updated", { actionRequiredKind: "question" })
    await append("session.attention.updated", { actionRequiredKind: "permission" })
    await append("session.attention.updated", {})
    await append("session.attention.updated", { actionRequiredKind: "question" })

    expect(await pending()).toEqual([
      { type: "waiting_for_user", kind: "question" },
      { type: "waiting_for_user", kind: "permission" },
      { type: "waiting_for_user", kind: "question" }
    ])
  })

  it("lists the chats with something to say and forgets each announcement once made", async () => {
    const { db, chat, session, append, pending } = await fixture()
    const quiet = await chat()
    await append("session.error", { message: "boom" })

    expect(await run(db.listAnnouncingSessions)).toEqual([session])
    expect(await pending(quiet)).toEqual([])
    const [announcement] = await run(db.listSessionAnnouncements(session))
    await run(db.forgetSessionAnnouncement(announcement!.id))
    expect(await run(db.listAnnouncingSessions)).toEqual([])
  })

  it("remembers which chats woke an agent until the user types to it", async () => {
    const { db, chat, session, append } = await fixture()
    const child = await chat()
    await run(db.noteSessionWake(session.toUpperCase(), child))
    await run(db.noteSessionWake(session, child))
    await run(db.noteSessionWake(session, "plugin:server-a"))
    expect(await run(db.sessionWokenBy(session))).toEqual(new Set([child, "plugin:server-a"]))

    await append("session.output", { role: "user", text: "a notice", origin: "event" })
    expect((await run(db.sessionWokenBy(session))).size).toBe(2)
    await append("session.output", { role: "user", text: "typed", origin: "system" })
    expect(await run(db.sessionWokenBy(session))).toEqual(new Set())

    await run(db.noteSessionWake(session, child))
    await run(db.forgetSessionWakes(session))
    expect(await run(db.sessionWokenBy(session))).toEqual(new Set())
  })
})
