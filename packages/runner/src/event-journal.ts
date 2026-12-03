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
  writeFileSync,
  writeSync
} from "node:fs"
import { join } from "node:path"
import { crc32 } from "node:zlib"

import { Option, Schema } from "effect"

import { JournaledEvent } from "./journal-records.js"
import { decodeMessage, encodeMessage } from "./wire-frames.js"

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
}

const DEFAULT_LIMIT_BYTES = 1024 * 1024 * 1024
const DEFAULT_SEGMENT_BYTES = 8 * 1024 * 1024
const MEMORY_BYTES = 16 * 1024 * 1024
const RECORD_HEAD_BYTES = 8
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
  const id = journalIdentity(directory)
  let confirmed = readConfirmed(directory)
  const segments = recoverSegments(directory, confirmed)
  let appended = Math.max(confirmed, segments.at(-1)?.last ?? 0)
  let durable = appended
  let fd: number | undefined
  let flushing = false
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
    if (fd !== undefined) closeSync(fd)
    const segment: Segment = {
      first,
      path: segmentPath(directory, first),
      last: first - 1,
      bytes: 0
    }
    fd = openSync(segment.path, "a")
    segments.push(segment)
    return { segment, fd }
  }

  const flush = (): void => {
    if (flushing || closed || pending.length === 0) return

    flushing = true
    const batch = pending.splice(0)
    let written: { readonly segment: Segment; readonly fd: number }
    try {
      written = activeSegment(batch[0]?.record.seq ?? appended)
      writeSync(written.fd, Buffer.concat(batch.map((entry) => entry.frame)))
    } catch {
      retryLater(batch)
      return
    }
    written.segment.bytes += batch.reduce((total, entry) => total + entry.frame.length, 0)
    written.segment.last = batch.at(-1)?.record.seq ?? written.segment.last
    const settle = (error: Error | null): void => {
      if (closed) return
      if (error !== null) {
        setTimeout(() => sync(written.fd, settle), retryMs).unref()
        return
      }
      flushing = false
      durable = written.segment.last
      for (const entry of batch) recent.add(entry.record, entry.frame.length)
      for (const entry of batch) entry.saved.resolve()
      for (const listener of durableListeners) listener()
      for (const waiter of savedWaiters.splice(0)) waiter()
      flush()
    }
    sync(written.fd, settle)
  }

  const retryLater = (batch: ReadonlyArray<Pending>): void => {
    pending.unshift(...batch)
    if (fd !== undefined) {
      const segment = segments.at(-1)
      if (segment !== undefined) ftruncateSync(fd, segment.bytes)
    }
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
        if (fd !== undefined) closeSync(fd)
        fd = undefined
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
      if (fd !== undefined) closeSync(fd)
      fd = undefined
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

const recordFrame = (payload: Buffer): Buffer => {
  const head = Buffer.allocUnsafe(RECORD_HEAD_BYTES)
  head.writeUInt32BE(payload.length, 0)
  head.writeUInt32BE(crc32(payload), 4)
  return Buffer.concat([head, payload])
}

const decodeRecord = Schema.decodeUnknownOption(JournaledEvent)

interface ParsedSegment {
  readonly records: ReadonlyArray<JournaledEvent>
  readonly validBytes: number
}

const parseSegment = (bytes: Buffer, after = 0): ParsedSegment => {
  const records: Array<JournaledEvent> = []
  let offset = 0
  let previous = 0
  while (offset + RECORD_HEAD_BYTES <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + RECORD_HEAD_BYTES + length
    if (end > bytes.length) break
    const payload = bytes.subarray(offset + RECORD_HEAD_BYTES, end)
    if (crc32(payload) !== bytes.readUInt32BE(offset + 4)) break
    const record = decodedRecord(payload)
    if (record === undefined || record.seq <= previous) break
    previous = record.seq
    if (record.seq > after) records.push(record)
    offset = end
  }
  return { records, validBytes: offset }
}

const decodedRecord = (payload: Buffer): JournaledEvent | undefined => {
  try {
    return Option.getOrUndefined(decodeRecord(decodeMessage(payload)))
  } catch {
    return undefined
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
    const parsed = parseSegment(bytes)
    const last = parsed.records.at(-1)?.seq ?? entry.first - 1
    if (parsed.validBytes < bytes.length) truncateTo(path, parsed.validBytes)
    if (last <= confirmed || parsed.validBytes === 0) {
      rmSync(path, { force: true })
      continue
    }
    segments.push({ first: entry.first, path, last, bytes: parsed.validBytes })
    if (next !== undefined && parsed.validBytes < bytes.length) break
  }
  return segments
}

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
    | { readonly path: string; readonly size: number; readonly parsed: ParsedSegment }
    | undefined

  const recordsOf = (segment: Segment): ReadonlyArray<JournaledEvent> => {
    if (cached?.path !== segment.path || cached.size !== segment.bytes) {
      const bytes = readFileSync(segment.path).subarray(0, segment.bytes)
      cached = { path: segment.path, size: segment.bytes, parsed: parseSegment(bytes) }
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
