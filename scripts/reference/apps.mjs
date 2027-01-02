import { boardPage } from "../../packages/blood/scripts/trial-apps/page.mjs"

const path = "/v1/plugins/apps/board"

export const boardTurn = {
  prompt: "Show the board",
  seconds: 4,
  parts: [{ text: "Here is the board." }],
  apps: [
    {
      viewId: "board",
      serverId: "notes",
      serverName: "Notebook",
      toolName: "show_board",
      resourceUri: "ui://trial/board"
    }
  ]
}

export const appAnswer = (machine, url) => {
  if (!machine.app) return undefined
  if (url.pathname === `${path}/token`)
    return { url: `${path}?token=sample`, expiresAt: new Date(Date.now() + 600_000).toISOString() }
  if (url.pathname !== path) return undefined
  return new Response(boardPage(url.searchParams.get("theme")), {
    headers: { "content-type": "text/html; charset=utf-8" }
  })
}
