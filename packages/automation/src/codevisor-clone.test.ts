import { expect, it, onTestFinished, vi } from "vitest"

import { makeCodevisorProvider } from "./codevisor-provider.js"

it("returns the finished project to projects.clone callers across a background setup", async () => {
  const project = { id: "existing", name: "Project", locations: [] }
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    if (init.method === "POST" && url.searchParams.get("background") === "1")
      return Response.json({ cloneId: "pending" }, { status: 202 })
    if (init.method === "GET" && url.pathname === "/v1/projects/from-git/pending")
      return Response.json(project)
    throw new Error("Unexpected request")
  })
  vi.stubGlobal("fetch", fetch)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const provider = makeCodevisorProvider(
    () => "http://127.0.0.1",
    async () => "token"
  )
  const result = await provider.invoke({ sessionId: "session" }, "projects.clone", {
    url: "https://example.org/project.git"
  })
  expect(result.content).toMatchObject([
    { type: "text", text: expect.stringContaining("existing") }
  ])
})
