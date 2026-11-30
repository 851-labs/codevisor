import type { Project, SessionSummary } from "@codevisor/api"
import Database from "better-sqlite3"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { DatabaseError, makeDatabase } from "./index.js"
import { buildV4Fixture, run, tempDatabase } from "./test-support.js"

describe("@codevisor/db", () => {
  it("reports a reusable blocking data upgrade and installs the canonical schema", async () => {
    const filename = tempDatabase()
    const progress: Array<{
      state: string
      completed: number
      total: number
    }> = []
    const db = await run(
      makeDatabase({
        filename,
        serverId: "local",
        onDataUpgradeProgress: (update) => progress.push(update)
      })
    )

    try {
      expect(progress[0]?.state).toBe("running")
      expect(progress.at(-1)).toMatchObject({ state: "completed" })
      expect(progress.at(-1)?.completed).toBe(progress.at(-1)?.total)
      const sqlite = new Database(filename)
      try {
        for (const table of ["chat_items", "chat_parts", "session_events", "session_chat_state"]) {
          expect(
            sqlite
              .prepare("select name from sqlite_master where type = 'table' and name = ?")
              .get(table)
          ).toMatchObject({ name: table })
        }
      } finally {
        sqlite.close()
      }
    } finally {
      await Effect.runPromise(db.close)
    }
  })

  it("reports no data upgrade when reopening an upgraded database", async () => {
    const filename = tempDatabase()
    await Effect.runPromise((await run(makeDatabase({ filename, serverId: "local" }))).close)
    const progress: Array<string> = []

    const reopened = await run(
      makeDatabase({
        filename,
        serverId: "local",
        onDataUpgradeProgress: (update) => progress.push(update.id)
      })
    )
    await Effect.runPromise(reopened.close)

    expect(progress).toEqual([])
  })

  it("adopts rows written under a former server identity", async () => {
    const filename = tempDatabase()
    const before = await run(makeDatabase({ filename, serverId: "local" }))
    let project: Project
    try {
      project = await run(before.createProject({ folderPath: "/tmp/adopted-project" }))
      await run(before.createWorktree(project.id, "sushi", "codevisor/sushi"))
    } finally {
      await Effect.runPromise(before.close)
    }

    const after = await run(makeDatabase({ filename, serverId: "stock-cloud" }))
    try {
      const adopted = (await run(after.listProjects)).find(
        (candidate) => candidate.id === project.id
      )
      expect(adopted?.locations).toMatchObject([{ serverId: "stock-cloud" }])
      expect(await run(after.listWorktrees(project.id))).toMatchObject([
        { serverId: "stock-cloud" }
      ])
    } finally {
      await Effect.runPromise(after.close)
    }
  })

  it("skips integrity and identity scans on an unchanged database", async () => {
    const filename = tempDatabase()
    const first = await run(makeDatabase({ filename, serverId: "stable" }))
    await run(first.close)
    const prepare = vi.spyOn(Database.prototype, "prepare")
    const pragma = vi.spyOn(Database.prototype, "pragma")
    try {
      const next = await run(makeDatabase({ filename, serverId: "stable" }))
      try {
        expect(pragma.mock.calls.some(([sql]) => sql === "foreign_key_check")).toBe(false)
        expect(
          prepare.mock.calls.some(([sql]) => sql.includes("update events set server_id"))
        ).toBe(false)
      } finally {
        await run(next.close)
      }
    } finally {
      prepare.mockRestore()
      pragma.mockRestore()
    }
    const sqlite = new Database(filename)
    try {
      expect(
        sqlite.prepare("select value from instance_meta where key = 'adopted-server-id'").get()
      ).toEqual({ value: "stable" })
    } finally {
      sqlite.close()
    }
  })

  it("drops former-identity rows that collide with current-identity twins", async () => {
    const filename = tempDatabase()
    const before = await run(makeDatabase({ filename, serverId: "stock-cloud" }))
    let project: Project
    try {
      project = await run(before.createProject({ folderPath: "/tmp/twin-project" }))
    } finally {
      await Effect.runPromise(before.close)
    }

    const sqlite = new Database(filename)
    try {
      sqlite.prepare("delete from instance_meta where key = 'adopted-server-id'").run()
      sqlite
        .prepare(
          `insert into project_locations (id, project_id, server_id, folder_path, created_at)
         values ('stale-location', ?, 'local', '/tmp/twin-project', '2026-01-01T00:00:00.000Z')`
        )
        .run(project.id)
    } finally {
      sqlite.close()
    }

    const after = await run(makeDatabase({ filename, serverId: "stock-cloud" }))
    try {
      const adopted = (await run(after.listProjects)).find(
        (candidate) => candidate.id === project.id
      )
      expect(adopted?.locations).toHaveLength(1)
      expect(adopted?.locations).toMatchObject([{ serverId: "stock-cloud" }])
    } finally {
      await Effect.runPromise(after.close)
    }
  })

  it("backfills transcript pages from an older event log", async () => {
    const filename = tempDatabase()
    buildV4Fixture(filename)
    const sqlite = new Database(filename)
    try {
      sqlite
        .prepare(
          "insert into events (server_id, kind, subject_id, created_at, payload) values (?, ?, ?, ?, ?)"
        )
        .run(
          "local",
          "session.output",
          "sess-1",
          "2026-06-01T01:04:00.000Z",
          JSON.stringify({ role: "user", text: "from history" })
        )
    } finally {
      sqlite.close()
    }

    const db = await run(makeDatabase({ filename, serverId: "local" }))
    try {
      const page = await run(db.getTranscriptPage("sess-1", undefined, 32))
      expect(page.items).toMatchObject([{ sequence: 0, role: "user", text: "from history" }])

      const migrated = new Database(filename)
      try {
        expect(
          migrated
            .prepare("select state, completed, total from backfill_jobs where id = ?")
            .get("canonical-session-chat-v1")
        ).toMatchObject({ state: "completed" })
      } finally {
        migrated.close()
      }
    } finally {
      await run(db.close)
    }
  })

  it("backfills complete legacy transcript rows and blocks a mismatched projection", async () => {
    const filename = tempDatabase()
    const initial = await run(makeDatabase({ filename, serverId: "local" }))
    let project: Project
    let session: SessionSummary
    let conversationFallback: SessionSummary
    try {
      project = await run(initial.createProject({ folderPath: "/tmp/legacy-transcript" }))
      session = await run(initial.createSession({ projectId: project.id, harnessId: "codex" }))
      conversationFallback = await run(
        initial.createSession({ projectId: project.id, harnessId: "codex" })
      )
    } finally {
      await Effect.runPromise(initial.close)
    }

    const sqlite = new Database(filename)
    try {
      sqlite
        .prepare(
          `insert into transcript_items (
          id, session_id, sequence, role, text, created_at, updated_at,
          is_generating, has_details, turn_id, started_at, ended_at,
          stop_reason, stop_detail, plan_document, attachments, revision
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "legacy-assistant",
          session.id,
          0,
          "assistant",
          "legacy answer",
          "2026-06-01T00:00:00.000Z",
          "2026-06-01T00:01:00.000Z",
          0,
          1,
          "legacy-turn",
          "2026-06-01T00:00:00.000Z",
          "2026-06-01T00:01:00.000Z",
          "end_turn",
          "done",
          "legacy plan",
          '[{"fileId":"file-1","name":"a.txt","mimeType":"text/plain","sizeBytes":1,"kind":"file"}]',
          4
        )
      sqlite
        .prepare(
          `insert into transcript_items (
          id, session_id, sequence, role, text, created_at, updated_at,
          is_generating, has_details, turn_id, started_at, ended_at,
          stop_reason, stop_detail, plan_document, attachments, revision
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "legacy-user",
          session.id,
          1,
          "user",
          "legacy question",
          "2026-06-01T00:02:00.000Z",
          "2026-06-01T00:02:00.000Z",
          1,
          0,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          1
        )
      sqlite
        .prepare(
          `insert into conversation_items (
          id, session_id, role, text, created_at, is_generating, message_id, attachments
        ) values (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "legacy-conversation",
          conversationFallback.id,
          "user",
          "conversation fallback",
          "2026-06-01T00:03:00.000Z",
          1,
          "legacy-message",
          '[{"fileId":"file-2","name":"b.txt","mimeType":"text/plain","sizeBytes":2,"kind":"file"}]'
        )
      sqlite
        .prepare("insert into transcript_routes (session_id, route_key, item_id) values (?, ?, ?)")
        .run(session.id, "turn:legacy-turn", "legacy-assistant")
      sqlite
        .prepare(
          `insert into events (
          server_id, kind, subject_id, created_at, payload, transcript_item_id
        ) values (?, ?, ?, ?, ?, ?)`
        )
        .run(
          "local",
          "session.output",
          session.id,
          "2026-06-01T00:00:30.000Z",
          JSON.stringify({ role: "assistant", text: "legacy answer" }),
          "legacy-assistant"
        )
      sqlite
        .prepare("update backfill_jobs set state = 'failed', completed = 0 where id = ?")
        .run("canonical-session-chat-v1")
      sqlite.prepare("delete from backfill_jobs where id = ?").run("persisted-transcript-state-v1")
    } finally {
      sqlite.close()
    }

    const migrated = await run(makeDatabase({ filename, serverId: "local" }))
    try {
      const page = await run(migrated.getTranscriptPage(session.id, undefined, 8))
      expect(page.items[0]).toMatchObject({
        id: "legacy-assistant",
        text: "legacy answer",
        planDocument: "legacy plan",
        attachments: [
          {
            fileId: "file-1",
            name: "a.txt",
            mimeType: "text/plain",
            sizeBytes: 1,
            kind: "file"
          }
        ],
        stopDetail: "done",
        stopReason: "end_turn",
        turnId: "legacy-turn"
      })
      expect(page.items[1]).toMatchObject({
        id: "legacy-user",
        isGenerating: true,
        text: "legacy question"
      })
      expect(
        (await run(migrated.getSessionDetail(conversationFallback.id))).conversation[0]
      ).toMatchObject({
        isGenerating: true,
        text: "conversation fallback"
      })
      const details = await run(migrated.getTranscriptItemDetails(session.id, "legacy-assistant"))
      expect(details?.entries).toHaveLength(2)
    } finally {
      await Effect.runPromise(migrated.close)
    }

    const corrupted = new Database(filename)
    try {
      corrupted
        .prepare("update chat_parts set text = 'corrupt' where item_id = ? and kind = 'text'")
        .run("legacy-assistant")
      corrupted
        .prepare("update backfill_jobs set state = 'failed' where id = ?")
        .run("canonical-session-chat-v1")
    } finally {
      corrupted.close()
    }

    const progress: Array<{ state: string; error?: string | undefined }> = []
    await expect(
      run(
        makeDatabase({
          filename,
          serverId: "local",
          onDataUpgradeProgress: (update) => progress.push(update)
        })
      )
    ).rejects.toBeInstanceOf(DatabaseError)
    expect(progress.at(-1)).toMatchObject({ state: "failed" })
    expect(progress.at(-1)?.error).toContain("verification failed")
  })
})
