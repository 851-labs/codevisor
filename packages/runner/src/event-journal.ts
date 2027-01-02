import { randomUUID } from "node:crypto"
import {
  closeSync,
  fdatasync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

import type { JournaledEvent } from "./journal-records.js"
import {
  parseRecords,
  RECORD_HEAD_BYTES,
  recordFrame,
  writeFully,
  type ParsedRecords
} from "./record-frames.js"
import { encodeMessage } from "./wire-frames.js"

export interface EventJournal {
  readonly id: string
  readonly append: (
    route: string,
    event: JournaledEvent["event"],
    answers?: string
  ) => Promise<void>
  readonly accept: (
    route: string,
    event: JournaledEvent["event"],
    answers?: string
  ) => Promise<void>
  readonly appended: () => number
  readonly durable: () => number
  readonly confirmed: () => number
  readonly read: (after: number, limit: number) => ReadonlyArray<JournaledEvent>
  readonly confirm: (seq: number) => void
  readonly onDurable: (listener: () => void) => void
  readonly saved: () => Promise<void>
  readonly close: () => void
}

export interface JournalOptions {
  readonly limitBytes?: number
  readonly segmentBytes?: number
  readonly sync?: (fd: number, done: (error: Error | null) => void) => void
  readonly retryMs?: number
  readonly log?: (line: string) => void
}

const DEFAULT_LIMIT_BYTES = 1024 * 1024 * 1024
const DEFAULT_SEGMENT_BYTES = 8 * 1024 * 1024
const MEMORY_BYTES = 16 * 1024 * 1024
const SEGMENT_SUFFIX = ".events"
const CONFIRMED_FILE = "confirmed"
const IDENTITY_FILE = "journal.json"

interface Segment {
  readonly first: number
  readonly path: string
  last: number
  bytes: number
}

interface Pending {
  readonly record: JournaledEvent
  readonly frame: Buffer
  readonly saved: PromiseWithResolvers<void>
}

export const openEventJournal = (directory: string, options: JournalOptions = {}): EventJournal => {
  mkdirSync(directory, { recursive: true })
  const limitBytes = options.limitBytes ?? DEFAULT_LIMIT_BYTES
  const segmentBytes = options.segmentBytes ?? DEFAULT_SEGMENT_BYTES
  const sync = options.sync ?? fdatasync
  const retryMs = options.retryMs ?? 1_000
  const log = options.log ?? (() => undefined)
  const id = journalIdentity(directory)
  let confirmed = readConfirmed(directory)
  const segments = recoverSegments(directory, confirmed)
  let appended = Math.max(confirmed, segments.at(-1)?.last ?? 0)
  let durable = appended
  let fd: number | undefined
  let flushing = false
  let failing = false
  let closed = false
  let confirmedWrite: ReturnType<typeof setTimeout> | undefined
  const pending: Array<Pending> = []
  const waitingForSpace: Array<() => void> = []
  const durableListeners: Array<() => void> = []
  const savedWaiters: Array<() => void> = []
  const reader = makeSegmentReader()
  const recent = makeRecentRecords()

  const storedBytes = (): number =>
    segments.reduce((total, segment) => total + segment.bytes, 0) +
    pending.reduce((total, entry) => total + entry.frame.length, 0)

  const activeSegment = (first: number): { readonly segment: Segment; readonly fd: number } => {
    const last = segments.at(-1)
    if (last !== undefined && fd !== undefined && last.bytes < segmentBytes) {
      return { segment: last, fd }
    }
    closeActiveFile()
    const segment: Segment = {
      first,
      path: segmentPath(directory, first),
      last: first - 1,
      bytes: 0
    }
    rmSync(segment.path, { force: true })
    fd = openSync(segment.path, "a")
    segments.push(segment)
    return { segment, fd }
  }

  const closeActiveFile = (): void => {
    const open = fd
    fd = undefined
    if (open !== undefined) closeQuietly(open)
  }

  const flush = (): void => {
    if (flushing || closed || pending.length === 0) return

    flushing = true
    const batch = [...pending]
    let written: { readonly segment: Segment; readonly fd: number }
    try {
      written = activeSegment(batch[0]?.record.seq ?? appended)
      writeFully(written.fd, Buffer.concat(batch.map((entry) => entry.frame)))
    } catch (cause) {
      retryInNewSegment(cause)
      return
    }
    sync(written.fd, (error) => {
      if (closed) return
      if (error !== null) {
        retryInNewSegment(error)
        return
      }
      markSaved(batch, written.segment)
      flush()
    })
  }

  const markSaved = (batch: ReadonlyArray<Pending>, segment: Segment): void => {
    if (failing) log("Chat updates are saving to disk again")
    failing = false
    flushing = false
    pending.splice(0, batch.length)
    segment.bytes += batch.reduce((total, entry) => total + entry.frame.length, 0)
    segment.last = batch.at(-1)?.record.seq ?? segment.last
    durable = segment.last
    for (const entry of batch) recent.add(entry.record, entry.frame.length)
    for (const entry of batch) entry.saved.resolve()
    for (const listener of durableListeners) listener()
    for (const waiter of savedWaiters.splice(0)) waiter()
  }

  const retryInNewSegment = (cause: unknown): void => {
    if (!failing) log(`Chat updates can't be saved to disk, trying again: ${messageOf(cause)}`)
    failing = true
    closeActiveFile()
    if (segments.at(-1)?.bytes === 0) segments.pop()
    const retry = setTimeout(() => {
      flushing = false
      flush()
    }, retryMs)
    retry.unref()
  }

  const hasSpaceFor = (bytes: number): boolean =>
    storedBytes() + bytes <= limitBytes || (segments.length === 0 && pending.length === 0)

  const afterSpaceFor = async (bytes: number): Promise<void> => {
    while (!hasSpaceFor(bytes)) {
      await new Promise<void>((resolve) => waitingForSpace.push(resolve))
    }
  }

  const releaseSpace = (): void => {
    for (const resume of waitingForSpace.splice(0)) resume()
  }

  const dropConfirmedSegments = (): void => {
    while (segments.length > 0) {
      const [oldest] = segments
      if (oldest === undefined || oldest.last > confirmed) return
      if (oldest === segments.at(-1)) {
        if (flushing) return
        closeActiveFile()
      }
      rmSync(oldest.path, { force: true })
      segments.shift()
    }
  }

  const saveConfirmedSoon = (): void => {
    if (confirmedWrite !== undefined) return

    confirmedWrite = setTimeout(() => {
      confirmedWrite = undefined
      writeConfirmed(directory, confirmed)
    }, 200)
    confirmedWrite.unref()
  }

  const enqueue = async (
    route: string,
    event: JournaledEvent["event"],
    answers: string | undefined
  ): Promise<{ readonly saved: Promise<void> }> => {
    const probe = encodeMessage({ seq: appended + 1, route, event, answers })
    await afterSpaceFor(probe.length + RECORD_HEAD_BYTES)
    if (closed) throw new Error("The runner's event journal is closed")
    appended += 1
    const record = { seq: appended, route, event, ...(answers === undefined ? {} : { answers }) }
    const saved = Promise.withResolvers<void>()
    pending.push({ record, frame: recordFrame(encodeMessage(record)), saved })
    queueMicrotask(flush)
    return { saved: saved.promise }
  }

  return {
    id,
    append: async (route, event, answers) => (await enqueue(route, event, answers)).saved,
    accept: async (route, event, answers) => {
      await enqueue(route, event, answers)
    },
    appended: () => appended,
    durable: () => durable,
    confirmed: () => confirmed,
    read: (after, limit) => {
      const from = Math.max(after, confirmed)
      return recent.read(from, durable, limit) ?? reader.read(segments, from, durable, limit)
    },
    confirm: (seq) => {
      const through = Math.min(seq, durable)
      if (through <= confirmed) return

      confirmed = through
      recent.dropThrough(through)
      dropConfirmedSegments()
      saveConfirmedSoon()
      releaseSpace()
    },
    onDurable: (listener) => {
      durableListeners.push(listener)
    },
    saved: () => {
      const through = appended
      const waitUntilSaved = (): Promise<void> =>
        closed || durable >= through
          ? Promise.resolve()
          : new Promise<void>((resolve) => savedWaiters.push(resolve)).then(waitUntilSaved)
      return waitUntilSaved()
    },
    close: () => {
      if (closed) return

      closed = true
      clearTimeout(confirmedWrite)
      writeConfirmed(directory, confirmed)
      closeActiveFile()
      releaseSpace()
      for (const waiter of savedWaiters.splice(0)) waiter()
    }
  }
}

const makeRecentRecords = () => {
  const records: Array<{ readonly record: JournaledEvent; readonly bytes: number }> = []
  let bytes = 0

  const dropOldest = (): void => {
    const oldest = records.shift()
    if (oldest !== undefined) bytes -= oldest.bytes
  }

  return {
    add: (record: JournaledEvent, size: number): void => {
      records.push({ record, bytes: size })
      bytes += size
      for (
        let over = bytes > MEMORY_BYTES;
        over && records.length > 1;
        over = bytes > MEMORY_BYTES
      ) {
        dropOldest()
      }
    },
    dropThrough: (seq: number): void => {
      while ((records[0]?.record.seq ?? Number.POSITIVE_INFINITY) <= seq) dropOldest()
    },
    read: (
      after: number,
      durable: number,
      limit: number
    ): ReadonlyArray<JournaledEvent> | undefined => {
      const first = records[0]?.record.seq
      if (first === undefined || first > after + 1) {
        return first === undefined && after >= durable ? [] : undefined
      }
      const found: Array<JournaledEvent> = []
      for (const { record } of records) {
        if (record.seq <= after || record.seq > durable) continue
        found.push(record)
        if (found.length >= limit) break
      }
      return found
    }
  }
}

const recoverSegments = (directory: string, confirmed: number): Array<Segment> => {
  const found = readdirSync(directory)
    .filter((name) => name.endsWith(SEGMENT_SUFFIX))
    .map((name) => ({ first: Number(name.slice(0, -SEGMENT_SUFFIX.length)), name }))
    .filter((entry) => Number.isSafeInteger(entry.first) && entry.first > 0)
    .toSorted((left, right) => left.first - right.first)
  const segments: Array<Segment> = []
  for (const [index, entry] of found.entries()) {
    const path = join(directory, entry.name)
    const next = found[index + 1]
    const bytes = readFileSync(path)
    const parsed = parseRecords(bytes, next?.first)
    const last = parsed.records.at(-1)?.seq ?? entry.first - 1
    if (parsed.validBytes < bytes.length) truncateTo(path, parsed.validBytes)
    if (last <= confirmed || parsed.validBytes === 0) {
      rmSync(path, { force: true })
      continue
    }
    segments.push({ first: entry.first, path, last, bytes: parsed.validBytes })
    if (next !== undefined && parsed.validBytes < bytes.length && last + 1 < next.first) break
  }
  return segments
}

const closeQuietly = (fd: number): void => {
  try {
    closeSync(fd)
  } catch {
    return
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const truncateTo = (path: string, bytes: number): void => {
  const fd = openSync(path, "r+")
  try {
    ftruncateSync(fd, bytes)
  } finally {
    closeSync(fd)
  }
}

const makeSegmentReader = () => {
  let cached:
    | { readonly path: string; readonly size: number; readonly parsed: ParsedRecords }
    | undefined

  const recordsOf = (segment: Segment): ReadonlyArray<JournaledEvent> => {
    if (cached?.path !== segment.path || cached.size !== segment.bytes) {
      const bytes = readFileSync(segment.path).subarray(0, segment.bytes)
      cached = { path: segment.path, size: segment.bytes, parsed: parseRecords(bytes) }
    }
    return cached.parsed.records
  }

  return {
    read: (
      segments: ReadonlyArray<Segment>,
      after: number,
      durable: number,
      limit: number
    ): ReadonlyArray<JournaledEvent> => {
      const found: Array<JournaledEvent> = []
      for (const segment of segments) {
        if (segment.last <= after) continue
        if (segment.first > durable || found.length >= limit) break
        for (const record of recordsOf(segment)) {
          if (record.seq <= after || record.seq > durable) continue
          found.push(record)
          if (found.length >= limit) return found
        }
      }
      return found
    }
  }
}

const journalIdentity = (directory: string): string => {
  const path = join(directory, IDENTITY_FILE)
  const existing = readIdentity(path)
  if (existing !== undefined) return existing

  const id = randomUUID()
  writeAtomically(path, JSON.stringify({ id }))
  return id
}

const readIdentity = (path: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
    return typeof parsed === "object" &&
      parsed !== null &&
      "id" in parsed &&
      typeof parsed.id === "string"
      ? parsed.id
      : undefined
  } catch {
    return undefined
  }
}

const readConfirmed = (directory: string): number => {
  try {
    const value = Number(readFileSync(join(directory, CONFIRMED_FILE), "utf8").trim())
    return Number.isSafeInteger(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

const writeConfirmed = (directory: string, confirmed: number): void => {
  try {
    writeAtomically(join(directory, CONFIRMED_FILE), String(confirmed))
  } catch {
    return
  }
}

const writeAtomically = (path: string, contents: string): void => {
  const staging = `${path}.${String(process.pid)}.tmp`
  writeFileSync(staging, contents)
  renameSync(staging, path)
}

const segmentPath = (directory: string, first: number): string =>
  join(directory, `${String(first).padStart(16, "0")}${SEGMENT_SUFFIX}`)
