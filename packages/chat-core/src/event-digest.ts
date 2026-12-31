const FULL_TEXT_LIMIT = 32_000
const LIST_LIMIT = 40_000

export const mergeEventTexts = (texts: ReadonlyArray<string>): string => {
  const joined = texts.join(BLOCK_SEPARATOR)
  if (joined.length <= FULL_TEXT_LIMIT) return joined

  const blocks = texts.flatMap(eventBlocks)
  const listed = blocksToList(blocks)
  if (listed.size === 0) return joined

  return blocksAroundDigest(blocks, listed).join(BLOCK_SEPARATOR)
}

const OPENING = "<codevisor-event "
const CLOSING = "\n</codevisor-event>"
const BLOCK_SEPARATOR = "\n\n"
const BLOCK_BOUNDARY = `${CLOSING}${BLOCK_SEPARATOR}${OPENING}`
const DIGEST_TYPE = "session.digest"

const READABLE_LATER: ReadonlySet<string> = new Set([
  "session.turn_ended",
  "session.waiting_for_user",
  "session.errored",
  "execution.job_finished",
  "exec.task_finished"
])

interface EventBlock {
  readonly text: string
  readonly type: string | undefined
}

const eventBlocks = (text: string): ReadonlyArray<EventBlock> => {
  const parts = text.split(BLOCK_BOUNDARY)
  return parts.map((part, index) => {
    const opening = index === 0 ? "" : OPENING
    const closing = index === parts.length - 1 ? "" : CLOSING
    const block = `${opening}${part}${closing}`
    return { text: block, type: attributeOf(headerOf(block), "type") }
  })
}

const blocksToList = (blocks: ReadonlyArray<EventBlock>): ReadonlySet<EventBlock> => {
  const digests = blocks.filter(({ type }) => type === DIGEST_TYPE)
  const [newest, ...older] = blocks.filter(isReadableLater).toReversed()

  let fullText = newest?.text.length ?? 0
  const tooOld = older.filter(({ text }) => {
    fullText += text.length
    return fullText > FULL_TEXT_LIMIT
  })
  return new Set([...digests, ...tooOld])
}

const isReadableLater = ({ type }: EventBlock): boolean =>
  type !== undefined && READABLE_LATER.has(type)

const blocksAroundDigest = (
  blocks: ReadonlyArray<EventBlock>,
  listed: ReadonlySet<EventBlock>
): ReadonlyArray<string> => {
  const position = blocks.findIndex((block) => listed.has(block))
  const digest = digestOf(blocks.filter((block) => listed.has(block)))
  const after = blocks.slice(position).filter((block) => !listed.has(block))
  return [
    ...blocks.slice(0, position).map(({ text }) => text),
    digest,
    ...after.map(({ text }) => text)
  ]
}

const digestOf = (blocks: ReadonlyArray<EventBlock>): string => {
  const count = blocks.reduce((total, block) => total + eventsIn(block), 0)
  const latest = latestPerSubject(blocks.flatMap(linesOf))
  const lines = newestWithin(latest, LIST_LIMIT)
  return [
    `${OPENING}type="${DIGEST_TYPE}" count="${count}">`,
    `${earlierEvents(count)} piled up while you were busy. To keep this short, only the latest one per agent or job is listed, without its text, oldest first. ${howToRead}`,
    ...(lines.length < latest.length ? [missingAgents] : []),
    ...lines,
    CLOSING.trimStart()
  ].join("\n")
}

const earlierEvents = (count: number): string =>
  count === 1 ? "1 earlier event" : `${count} earlier events`

const howToRead =
  "Read the ones you need: agents.status({ agentId, machine }) returns an agent's last reply or open question, where machine is the machineId on its line if it has one. A job's line names its output file."

const missingAgents =
  "Even that list was too long, so the oldest are left out: agents.list shows every agent."

const eventsIn = (block: EventBlock): number => {
  if (block.type !== DIGEST_TYPE) return 1
  return Number(attributeOf(headerOf(block.text), "count") ?? 0)
}

const LINE_OPENING = "- "

const linesOf = (block: EventBlock): ReadonlyArray<string> => {
  if (block.type === DIGEST_TYPE) {
    return block.text.split("\n").filter((line) => line.startsWith(LINE_OPENING))
  }
  const attributes = headerOf(block.text)
    .slice(OPENING.length)
    .replace(/ subscriptionId="[^"]*"/, "")
  return [`${LINE_OPENING}${attributes}${outputFile(block.text)}`]
}

const outputFile = (text: string): string => {
  const path = /\nFull output: ([^\n]+)\n<\/codevisor-event>$/.exec(text)?.[1]
  return path === undefined ? "" : ` output="${path}"`
}

const latestPerSubject = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const latest = new Map<string, string>()
  for (const line of lines) {
    const subject = subjectOf(line)
    latest.delete(subject)
    latest.set(subject, line)
  }
  return [...latest.values()]
}

const subjectOf = (line: string): string =>
  attributeOf(line, "jobId") ?? attributeOf(line, "taskId") ?? attributeOf(line, "agentId") ?? line

const newestWithin = (lines: ReadonlyArray<string>, limit: number): ReadonlyArray<string> => {
  let length = 0
  const cut = lines.findLastIndex((line) => {
    length += line.length + 1
    return length > limit
  })
  return lines.slice(cut + 1)
}

const headerOf = (block: string): string => {
  if (!block.startsWith(OPENING)) return ""
  return block.slice(0, Math.max(0, block.indexOf(">\n")))
}

const attributeOf = (header: string, name: string): string | undefined =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(header)?.[1]
