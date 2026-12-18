import { expect, it } from "vitest"

import { createFirstSession, setUpWorkspace } from "./routes/session-test-support.js"
import { closeTestResources } from "./test-support-resources.js"
import { jsonRequest, waitFor } from "./test-support.js"

it.each(["slow prompt", "prompt until cancelled"])(
  "settles a held %s and its queued follow-up before closing the test database",
  async (first) => {
    const { agents, server, workspace } = await setUpWorkspace()
    const { id } = await createFirstSession(server, workspace)
    const send = (text: string) =>
      jsonRequest(server, `/v1/sessions/${id}/prompt`, {
        method: "POST",
        body: JSON.stringify({ text, delivery: "queue" })
      })
    await send(first)
    await waitFor(() => agents.prompts.length === 1)
    await send("follow-up")

    await closeTestResources()

    expect(agents.prompts.map(([, text]) => text)).toEqual([first, "follow-up"])
  }
)
