const topics = ["picker", "search", "cache", "sidebar", "export", "sign-in", "sync", "menu bar"]
const verbs = ["Tidy up", "Speed up", "Explain", "Test", "Rename", "Document", "Simplify", "Repair"]

const paragraph = (i, topic) =>
  `Step ${i}: the ${topic} now keeps what it found, so the second look costs nothing. ` +
  `I read the three places that use it, and **two of them** asked again for every row. ` +
  `They share one list now, and \`${topic.replace(" ", "-")}.ts\` is the only file that fills it.`

const code = (i) =>
  `\`\`\`ts\nexport function step${i}(rows: Row[], limit = ${20 + (i % 9)}): Row[] {\n` +
  `  const seen = new Set<string>()\n  return rows.filter((row) => !seen.has(row.id) && seen.add(row.id)).slice(0, limit)\n}\n\`\`\``

const list = (topic) =>
  `- The ${topic} opens with what it knew last time.\n- New rows come in without moving the others.\n` +
  `- A row that is gone fades, and the list closes after it.`

const table = (i) =>
  `| Case | Before | After |\n| --- | --- | --- |\n| ${100 + i} rows | ${12 + (i % 7)} ms | ${1 + (i % 3)} ms |\n` +
  `| Nothing found | 9 ms | 0 ms |`

const answers = [
  (i, topic) => paragraph(i, topic),
  (i, topic) => `${paragraph(i, topic)}\n\n${list(topic)}`,
  (i, topic) => `${paragraph(i, topic)}\n\n${code(i)}\n\nNothing else has to change.`,
  (i, topic) => `${list(topic)}\n\n${table(i)}`,
  (i, topic) => `Done. The ${topic} is next to the others now.`
]

const turnAt = (i) => {
  const topic = topics[i % topics.length]
  return {
    prompt: `${verbs[(i * 3) % verbs.length]} the ${topic}, please. This is request ${i}.`,
    seconds: 5 + (i % 50),
    parts: [{ text: answers[i % answers.length](i, topic) }]
  }
}

const growing = {
  prompt: "Write down everything that changed.",
  isGenerating: true,
  parts: [{ text: "Here is what changed." }]
}

const made = new Map()
export const longTurns = (messages) => {
  if (!made.has(messages))
    made.set(messages, [
      ...Array.from({ length: Math.ceil(messages / 2) - 1 }, (_, i) => turnAt(i + 1)),
      growing
    ])
  return made.get(messages)
}

export const served = { messages: 0, pages: 0 }

export const pageOf = (items, query) => {
  const end = query.get("before") ? Number(query.get("before")) : items.length
  const start = Math.max(0, end - Number(query.get("limit") ?? 50))
  served.messages = Math.max(served.messages, items.length - start)
  served.pages += 1
  return {
    items: items.slice(start, end),
    hasMore: start > 0,
    ...(start > 0 && { nextBefore: String(start) }),
    hasNewer: end < items.length
  }
}

const sentence = (n) =>
  `${n % 6 === 0 ? "\n\n" : " "}Change ${n} moved a little work out of the way, and nobody has to wait for it.`

export const writeOn = (send, itemId, { everyMilliseconds = 40 } = {}) => {
  let offset = growing.parts[0].text.length
  let sentences = 0
  let waiting = ""
  const timer = setInterval(() => {
    if (waiting === "") waiting = sentence((sentences += 1))
    const text = waiting.slice(0, 12)
    waiting = waiting.slice(12)
    send({
      sessionUpdate: "agent_message_patch",
      messageId: "message-0",
      text,
      offset,
      generation: 0,
      chatItemId: itemId
    })
    offset += text.length
  }, everyMilliseconds)
  return () => clearInterval(timer)
}
