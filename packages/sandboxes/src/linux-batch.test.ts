import { Buffer } from "node:buffer"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "vitest"

import { linuxBatch } from "./linux-batch.js"
import type { ExecRequest, ExecResult } from "./provider.js"

const run = (home: string, request: ExecRequest) =>
  new Promise<ExecResult>((resolve) => {
    const child = execFile(
      "sh",
      ["-c", request.script],
      { env: { ...process.env, HOME: home } },
      (error, stdout, stderr) => resolve({ exitCode: error ? 1 : 0, stdout, stderr })
    )
    child.stdin?.end(request.stdin)
  })

it.runIf(process.getuid?.() !== 0 && process.platform !== "win32")(
  "sends Linux sync data in order over loopback and only skips optional errors",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "sandbox-batch-"))
    const requests: Array<{ url: string | undefined; body: Buffer }> = []
    const server = createServer(async (req, res) => {
      const parts: Buffer[] = []
      for await (const chunk of req) parts.push(chunk)
      requests.push({ url: req.url, body: Buffer.concat(parts) })
      if (req.url === "/unavailable") res.writeHead(503).end("sensitive error")
      else res.end('{"ok":true}')
    })
    try {
      const bin = join(home, ".local", "bin")
      await mkdir(bin, { recursive: true })
      await symlink(process.execPath, join(bin, "codevisor"))
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing test port")
      const body = { token: "private-'雪'-$HOME" }
      const bytes = Buffer.from([0, 128, 255])
      const batch = linuxBatch(
        [
          { method: "PUT", path: "/settings", body },
          { method: "POST", path: "/unavailable", optional: true },
          { method: "PUT", path: "/blob", bytes }
        ],
        address.port
      )
      expect(batch.script).not.toContain("private")
      const sent = await run(home, batch)
      expect(sent.exitCode, sent.stderr).toBe(0)
      expect(JSON.parse(sent.stdout)).toEqual({
        failedSteps: [expect.stringContaining("HTTP 503")],
        reply: '{"ok":true}'
      })
      expect(requests).toEqual([
        { url: "/settings", body: Buffer.from(JSON.stringify(body)) },
        { url: "/unavailable", body: Buffer.from("{}") },
        { url: "/blob", body: bytes }
      ])
      const failed = await run(
        home,
        linuxBatch(
          [
            { method: "PUT", path: "/unavailable", body },
            { method: "POST", path: "/must-not-run" }
          ],
          address.port
        )
      )
      expect(failed.exitCode).not.toBe(0)
      expect(failed.stderr).toContain("HTTP 503")
      expect(failed.stderr).not.toMatch(/sensitive|private/)
      expect(requests).toHaveLength(4)
    } finally {
      server.close()
      await rm(home, { force: true, recursive: true })
    }
  }
)
