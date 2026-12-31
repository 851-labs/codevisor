import { createFork, forkId } from "./fork-fixture.mjs"
import { additionalChat } from "./remote-chat-fixture.mjs"

export function exampleFork(data) {
  const get = data.get
  const source = data.page
  const config = { sent: [] }
  source.skills = { invocationPrefix: "$", skills: [], commands: ["fork"] }
  data.get = async (route) => {
    if (route === "sessions/" + forkId) return structuredClone(config.copy)
    if (route === "sessions/" + forkId + "/queue") return []
    return get(route)
  }
  data.fork = (route, length) => {
    config.sent.push({ route, length })
    const row = createFork(data.nav, source)
    config.copy = row.copy
    additionalChat(data, row.copy, "I compared the second draft in this fork.")
    config.change?.(row)
    const { status, body } = row.result
    return { status, value: body }
  }
  return config
}
