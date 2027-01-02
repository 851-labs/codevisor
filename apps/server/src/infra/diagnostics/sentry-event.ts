import { randomUUID } from "node:crypto"

import { knownTags } from "./known-tags.js"
import { knownErrorName, knownWords } from "./known-words.js"
import { parseStackFrames, type StackFrame } from "./stack-frames.js"

export interface DiagnosticReport {
  readonly component: "http" | "process" | "runner" | "runner-events" | "turn"
  readonly sentence?: ReportSentence
  readonly groupBy?: "words" | "operation" | "held_up"
  readonly tags?: Readonly<Record<string, string>>
}

export type ReportSentence =
  | "Skipped an event of a chat that no longer exists"
  | "Put the events of a chat aside, because one can't be saved"
  | "Dropped events of a chat, because too many wait to be saved"

export interface DiagnosticEnvironment {
  readonly release: string
  readonly environment: string
  readonly tags: Readonly<Record<string, string>>
}

export interface SentryException {
  readonly type: string
  readonly value: string
  readonly stacktrace?: { readonly frames: ReadonlyArray<StackFrame> }
}

export interface SentryEvent {
  readonly event_id: string
  readonly timestamp: number
  readonly platform: "node"
  readonly level: "error"
  readonly release: string
  readonly environment: string
  readonly tags: Readonly<Record<string, string>>
  readonly fingerprint: ReadonlyArray<string>
  readonly sdk: {
    readonly name: string
    readonly version: string
    readonly settings: { readonly infer_ip: "never" }
  }
  readonly user: { readonly geo: { readonly region: "not recorded" } }
  readonly exception: { readonly values: ReadonlyArray<SentryException> }
}

export const buildSentryEvent = (
  cause: unknown,
  report: DiagnosticReport,
  environment: DiagnosticEnvironment,
  now: number
): SentryEvent => {
  const tags = knownTags({ ...environment.tags, ...report.tags, component: report.component })
  return {
    event_id: randomUUID().replaceAll("-", ""),
    timestamp: now / 1_000,
    platform: "node",
    level: "error",
    release: environment.release,
    environment: environment.environment,
    tags,
    fingerprint: fingerprint(cause, report, tags),
    sdk: { name: "codevisor.server", version: "1", settings: { infer_ip: "never" } },
    user: { geo: { region: "not recorded" } },
    exception: { values: exceptions(cause, report.sentence).toReversed() }
  }
}

const fingerprint = (
  cause: unknown,
  report: DiagnosticReport,
  tags: Readonly<Record<string, string>>
): ReadonlyArray<string> => {
  if (report.groupBy === undefined) return ["{{ default }}", report.component]
  if (report.groupBy === "words") return [report.component, wordsOf(cause)]
  const value = tags[report.groupBy] ?? "other"
  return [report.component, report.groupBy === "operation" ? `database:${value}` : value]
}

export const wordsOf = (cause: unknown): string =>
  knownWords(cause instanceof Error ? cause.message : String(cause))

const exceptions = (
  cause: unknown,
  sentence: ReportSentence | undefined
): ReadonlyArray<SentryException> => {
  const [first, ...nested] = causeChain(cause).map(toException)
  return [{ ...first!, ...(sentence === undefined ? {} : { value: sentence }) }, ...nested]
}

const maxLinkedCauses = 3

const causeChain = (cause: unknown): ReadonlyArray<unknown> => {
  const chain: unknown[] = [cause]
  let current = cause
  while (current instanceof Error && chain.length <= maxLinkedCauses) {
    const nested: unknown = current.cause ?? firstFailure(current)
    if (nested === undefined || chain.includes(nested)) break
    chain.push(nested)
    current = nested
  }
  return chain
}

const firstFailure = (cause: Error): unknown => {
  if (cause instanceof AggregateError) return cause.errors[0]
  return undefined
}

const toException = (cause: unknown): SentryException => {
  if (!(cause instanceof Error)) return { type: "NonError", value: wordsOf(cause) }

  const frames = parseStackFrames(cause)
  return {
    type: knownErrorName(cause.name),
    value: wordsOf(cause),
    ...(frames.length === 0 ? {} : { stacktrace: { frames } })
  }
}
