import type {
  EventKind,
  FileMetadata,
  PromptQueueItem,
  SessionUsage,
  TranscriptItem
} from "@codevisor/api"
import type { Effect } from "effect"

export interface OpenAssistantText {
  readonly itemId: string
  readonly entryKey: string
  readonly parentToolCallId: string
}

type Op<A = void> = Effect.Effect<A>

export interface ChatWrites {
  readonly append: (kind: EventKind, payload: unknown) => Op
  readonly recentTranscript: (limit: number) => Op<ReadonlyArray<TranscriptItem>>
  readonly fileMetadata: (fileId: string) => Op<FileMetadata | undefined>
  readonly openAssistantTexts: Op<ReadonlyArray<OpenAssistantText>>
  readonly markTextCapturesPending: (texts: ReadonlyArray<OpenAssistantText>) => Op
  readonly assistantText: (itemId: string, entryKey: string) => Op<string | undefined>
  readonly titleFromHarness: (title: string) => Op<unknown>
  readonly usage: Op<SessionUsage | undefined>
  readonly visiblePromptQueue: Op<ReadonlyArray<PromptQueueItem>>
  readonly releaseSteeredPrompts: (steerId: string) => Op
  readonly takeSteeredPrompt: (steerId: string) => Op<PromptQueueItem | undefined>
  readonly completePrompt: (promptId: string) => Op
}

export interface ChatStore {
  readonly openAssistantTexts: Op<ReadonlyArray<OpenAssistantText>>
  readonly together: <A>(write: (writes: ChatWrites) => Op<A>, alsoWrite?: Op) => Promise<A>
}
