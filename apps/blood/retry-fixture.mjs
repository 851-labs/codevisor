import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import {
  createdAt,
  later,
  messageId,
  mirrorTranscript,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

const sessionPath = "/v1/sessions/" + sessionId
const queuePath = sessionPath + "/queue"
export const snapshotPaths = ["/v1/navigation", sessionPath, queuePath]
export const promptRoute = "POST " + sessionPath + "/prompt"
export const text = "  Check the café.\nKeep the spacing.  "
export const partial = "I found the menu."
export const receipt = { accepted: true, sessionId, queueItemId: messageId, delivered: "sent" }

export async function retryServer(t, response) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { pages, detail, prompts, requests } = server
  const navigation = pages.get("/v1/navigation")
  const queue = pages.get(queuePath)
  const checkout = join(server.root, "checkout")
  await mkdir(checkout)
  navigation.projects[0].locations[0].folderPath = checkout
  navigation.checkouts[0].path = checkout
  navigation.workspaces[0].rootDirectory = checkout
  setSession(
    { navigation, detail },
    {
      cwd: checkout,
      createdBy: "user",
      sidebarState: "errored",
      hasUnreadError: true,
      lastTurnFailure: "error",
      latestAttentionSequence: 1
    }
  )
  const [user, assistant] = detail.items
  Object.assign(user, {
    id: "919e6251-a154-42f7-90d9-638b773c6b00",
    messageId: messageId.toUpperCase(),
    text,
    updatedAt: createdAt
  })
  Object.assign(assistant, {
    id: "eb811dd8-c25a-400e-a096-7854b6929154",
    turnId: "first-attempt",
    startedAt: createdAt,
    endedAt: later,
    text: partial,
    stopKind: "harnessFailed",
    stopReason: "end_turn",
    stopDetail: "unexpected status 500 Internal Server Error",
    revision: 2
  })
  detail.nextAfter = "after:2"
  mirrorTranscript(detail)
  routes[promptRoute] = (body) => {
    prompts.push(body)
    if (response && prompts.length === 1) return response
    return { status: 202, body: receipt }
  }
  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  return { ...server, navigation, queue, checkout, writes }
}

export function appendAnswer(server, answer) {
  const { detail, navigation } = server
  const sequence = detail.items.at(-1).sequence + 1
  detail.items.push({
    id: "736f458b-455e-4384-810f-10bea8258051",
    sessionId,
    sequence,
    role: "assistant",
    turnId: "second-attempt",
    createdAt: later,
    startedAt: later,
    endedAt: later,
    updatedAt: later,
    isGenerating: false,
    hasDetails: false,
    revision: 1,
    phase: "final",
    stopReason: "end_turn",
    ...answer
  })
  detail.nextAfter = "after:" + sequence
  detail.eventCursor++
  navigation.eventCursor++
  mirrorTranscript(detail)
}

export function changeSnapshot({ pages, navigation, detail, queue }, check, change) {
  const snapshot = structuredClone({ navigation, detail, queue })
  change(snapshot)
  const replacements = [snapshot.navigation, snapshot.detail, snapshot.queue]
  for (const [index, path] of snapshotPaths.entries()) {
    const original = pages.get(path)
    let reads = 0
    pages.set(path, {
      toJSON() {
        reads++
        return reads === check ? replacements[index] : original
      }
    })
  }
}
