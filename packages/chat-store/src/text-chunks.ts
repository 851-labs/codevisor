export interface ChunkedEvent {
  readonly seq: number
  readonly kind: string
  readonly payload: unknown
}

const MERGEABLE = new Set(["agent_message_chunk", "agent_thought_chunk"])

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  isRecord(value) ? value : undefined

interface TextChunk {
  readonly payload: Readonly<Record<string, unknown>>
  readonly content: Readonly<Record<string, unknown>>
  readonly text: string
}

const textChunk = (event: ChunkedEvent): TextChunk | undefined => {
  if (event.kind !== "session.output") return undefined
  const payload = record(event.payload)
  if (payload === undefined || !MERGEABLE.has(String(payload.sessionUpdate))) return undefined
  const content = record(payload.content)
  if (content?.type !== "text" || typeof content.text !== "string" || content.text === "") {
    return undefined
  }
  return { payload, content, text: content.text }
}

const sameApartFromText = (left: TextChunk, right: TextChunk): boolean =>
  JSON.stringify({ ...left.payload, content: { ...left.content, text: "" } }) ===
  JSON.stringify({ ...right.payload, content: { ...right.content, text: "" } })

export const mergeTextChunks = <E extends ChunkedEvent>(
  events: ReadonlyArray<E>
): ReadonlyArray<E> => {
  const merged: Array<E> = []
  let open: TextChunk | undefined
  let openText = ""
  for (const event of events) {
    const chunk = textChunk(event)
    if (chunk !== undefined && open !== undefined && sameApartFromText(open, chunk)) {
      openText += chunk.text
      merged[merged.length - 1] = {
        ...event,
        payload: { ...open.payload, content: { ...open.content, text: openText } }
      }
      continue
    }
    open = chunk
    openText = chunk?.text ?? ""
    merged.push(event)
  }
  return merged
}
