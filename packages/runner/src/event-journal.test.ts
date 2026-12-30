import {
  appendFileSync,
  fstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { openEventJournal, type JournalOptions } from "./event-journal.js"

const directory = (): string => {
  const path = mkdtempSync(join(tmpdir(), "event-journal-"))
  onTestFinished(() => rmSync(path, { recursive: true, force: true }))
  return path
}

const event = (text: string) => ({
  kind: "session.output" as const,
  subjectId: "agent-1",
  payload: { text }
})

const open = (path: string, options?: JournalOptions) => {
  const journal = openEventJournal(path, options)
  onTestFinished(journal.close)
  return journal
}

const texts = (records: ReadonlyArray<{ readonly event: { readonly payload: unknown } }>) =>
  records.map(({ event: { payload } }) =>
    typeof payload === "object" && payload !== null && "text" in payload ? String(payload.text) : ""
  )

const segmentFiles = (path: string): ReadonlyArray<string> =>
  readdirSync(path).filter((name) => name.endsWith(".events"))

describe("the runner's event journal", () => {
  it("numbers events in order and reads back what is saved", async () => {
    const journal = open(directory())

    await Promise.all([journal.append("chat-1", event("a")), journal.append("chat-2", event("b"))])
    await journal.append("chat-1", event("c"))

    const records = journal.read(0, 10)
    expect(records.map((record) => [record.seq, record.route])).toEqual([
      [1, "chat-1"],
      [2, "chat-2"],
      [3, "chat-1"]
    ])
    expect(texts(journal.read(1, 1))).toEqual(["b"])
    expect(journal.durable()).toBe(3)
  })

  it("keeps every unconfirmed event when the runner restarts, and carries on numbering", async () => {
    const path = directory()
    const first = openEventJournal(path)
    for (const text of ["a", "b", "c"]) await first.append("chat-1", event(text))
    first.confirm(1)
    first.close()

    const second = open(path)
    expect(second.id).toBe(first.id)
    expect(second.confirmed()).toBe(1)
    expect(texts(second.read(0, 10))).toEqual(["b", "c"])
    await second.append("chat-1", event("d"))
    expect(second.read(0, 10).map((record) => record.seq)).toEqual([2, 3, 4])
  })

  it("drops a torn last write and keeps everything before it", async () => {
    const path = directory()
    const first = openEventJournal(path)
    for (const text of ["a", "b"]) await first.append("chat-1", event(text))
    first.close()
    const [segment] = segmentFiles(path)
    if (segment === undefined) throw new Error("No segment was written")
    appendFileSync(join(path, segment), Buffer.from([0, 0, 0, 40, 1, 2, 3]))

    const second = open(path)
    expect(texts(second.read(0, 10))).toEqual(["a", "b"])
    await second.append("chat-1", event("c"))
    second.close()
    expect(texts(open(path).read(0, 10))).toEqual(["a", "b", "c"])
  })

  it("drops a record whose bytes were damaged, and everything after it", async () => {
    const path = directory()
    const first = openEventJournal(path)
    for (const text of ["a", "b", "c"]) await first.append("chat-1", event(text))
    first.close()
    const [segment] = segmentFiles(path)
    if (segment === undefined) throw new Error("No segment was written")
    const file = join(path, segment)
    const bytes = readFileSync(file)
    const damaged = bytes.length / 3 + 12
    bytes.writeUInt8((bytes.readUInt8(damaged) + 1) % 256, damaged)
    writeFileSync(file, bytes)

    expect(texts(open(path).read(0, 10))).toEqual(["a"])
  })

  it("deletes saved events only once they are confirmed", async () => {
    const path = directory()
    const journal = open(path, { segmentBytes: 1 })
    for (const text of ["a", "b", "c"]) await journal.append("chat-1", event(text))
    expect(segmentFiles(path)).toHaveLength(3)

    journal.confirm(2)
    expect(segmentFiles(path)).toHaveLength(1)
    expect(texts(journal.read(0, 10))).toEqual(["c"])

    journal.confirm(3)
    expect(segmentFiles(path)).toEqual([])
    await journal.append("chat-1", event("d"))
    expect(journal.read(0, 10).map((record) => record.seq)).toEqual([4])
  })

  it("never confirms past what is saved", async () => {
    const journal = open(directory())
    await journal.append("chat-1", event("a"))

    journal.confirm(10)
    expect(journal.confirmed()).toBe(1)
  })

  it("holds new events at its disk limit until the server confirms older ones", async () => {
    const journal = open(directory(), { limitBytes: 400, segmentBytes: 1 })
    await journal.append("chat-1", event("a".repeat(60)))
    await journal.append("chat-1", event("b".repeat(60)))
    let saved = false
    const third = journal.append("chat-1", event("c".repeat(60))).then(() => {
      saved = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(saved).toBe(false)

    journal.confirm(1)
    await third
    expect(texts(journal.read(0, 10)).map((text) => text[0])).toEqual(["b", "c"])
  })

  it("reads events back from disk once they no longer fit in memory", async () => {
    const path = directory()
    const journal = open(path, { segmentBytes: 64 * 1024 })
    const large = "x".repeat(1024 * 1024)
    for (let index = 0; index < 20; index += 1) {
      await journal.append("chat-1", event(`${String(index)}${large}`))
    }

    const records = journal.read(0, 30)
    expect(records.map((record) => record.seq)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1)
    )
    expect(texts(records).map((text) => text.slice(0, 2))).toEqual(
      Array.from({ length: 20 }, (_, index) => String(index).slice(0, 2).padEnd(2, "x"))
    )
  })

  it("keeps an event unsaved until the disk confirms it, retrying when syncing fails", async () => {
    const attempts: Array<(error: Error | null) => void> = []
    const journal = open(directory(), {
      sync: (_fd, done) => attempts.push(done),
      retryMs: 1
    })
    let saved = false
    const append = journal.append("chat-1", event("a")).then(() => {
      saved = true
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    attempts.shift()?.(new Error("EIO"))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(saved).toBe(false)
    expect(journal.durable()).toBe(0)
    expect(journal.read(0, 10)).toEqual([])

    attempts.shift()?.(null)
    await append
    expect(journal.durable()).toBe(1)
  })

  it("moves to a new file when the disk keeps refusing the current one", async () => {
    const path = directory()
    const refused = new Set<number>()
    const lines: Array<string> = []
    const journal = openEventJournal(path, {
      sync: (fd, done) => done(refused.has(fstatSync(fd).ino) ? new Error("EIO") : null),
      log: (line) => lines.push(line),
      retryMs: 1
    })
    await journal.append("chat-1", event("a"))
    const [current] = segmentFiles(path)
    if (current === undefined) throw new Error("No segment was written")
    refused.add(statSync(join(path, current)).ino)

    await Promise.all([journal.append("chat-1", event("b")), journal.append("chat-1", event("c"))])
    expect(texts(journal.read(0, 10))).toEqual(["a", "b", "c"])
    expect(lines).toEqual([
      "Chat updates can't be saved to disk, trying again: EIO",
      "Chat updates are saving to disk again"
    ])
    journal.close()

    const restarted = open(path)
    expect(texts(restarted.read(0, 10))).toEqual(["a", "b", "c"])
    await restarted.append("chat-1", event("d"))
    expect(restarted.read(0, 10).map((record) => record.seq)).toEqual([1, 2, 3, 4])
  })

  it("takes events in order without waiting for the disk, and syncs them together", async () => {
    const syncs: Array<(error: Error | null) => void> = []
    let synced = 0
    const journal = open(directory(), {
      sync: (_fd, done) => {
        synced += 1
        syncs.push(done)
      }
    })

    for (const text of ["a", "b", "c", "d"]) await journal.accept("chat-1", event(text))
    expect(journal.appended()).toBe(4)
    expect(journal.read(0, 10)).toEqual([])

    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1))
      const done = syncs.shift()
      if (done === undefined) break
      done(null)
    }
    expect(texts(journal.read(0, 10))).toEqual(["a", "b", "c", "d"])
    expect(journal.durable()).toBe(4)
    expect(synced).toBeLessThanOrEqual(2)
  })
})
