import { basename } from "node:path"

import { processCwd, trackProcessTree } from "@codevisor/processes"
import { Effect } from "effect"

import { conptyOutput } from "./conpty.js"
import { PORTABLE_TERM } from "./shell.js"
import type { TerminalProcess, TerminalSpawner } from "./types.js"
import { TerminalError } from "./types.js"

/* v8 ignore start */
export const nodePtySpawner: TerminalSpawner = {
  spawn: (request, handlers) =>
    Effect.tryPromise({
      try: async () => {
        const pty = await import("node-pty")
        const cursor = process.platform === "win32" ? request.initialCursor : undefined
        const child = pty.spawn(request.shell, [...(request.args ?? [])], {
          cols: request.cols,
          conptyInheritCursor: cursor !== undefined,
          cwd: request.cwd,
          env: request.env,
          name: request.env.TERM ?? PORTABLE_TERM,
          rows: request.rows
        })
        let exited = false
        const io: Pick<TerminalProcess, "write" | "resize"> = {
          write: (data) => {
            if (!exited) child.write(data)
          },
          resize: (cols, rows) => {
            if (exited) return
            try {
              child.resize(cols, rows)
            } catch {}
          }
        }
        const receive =
          cursor === undefined
            ? handlers.onOutput
            : conptyOutput(cursor, io.write, handlers.onOutput)
        child.onData(receive)
        if (process.platform === "win32") {
          child.onExit(({ exitCode }) => {
            exited = true
            handlers.onExit(exitCode)
          })
          const close = () => {
            if (!exited) child.kill()
          }
          return { ...io, kill: close, hangUp: close }
        }
        const tracked = trackProcessTree(child.pid, { detached: true })
        child.onExit(({ exitCode }) => {
          exited = true
          void tracked
            .then((tree) => tree.stop())
            .finally(() => handlers.onExit(exitCode))
            .catch(() => undefined)
        })
        const tree = await tracked
        return {
          ...io,
          kill: () => {
            void tree.stop().catch(() => {
              if (!exited) child.kill("SIGKILL")
            })
          },
          stop: () => tree.stop(),
          hangUp: () => {
            if (!exited) child.kill("SIGHUP")
          },
          tree: { member: tree.member, recentlyAlive: tree.recentlyAlive, cwd: processCwd },
          isShellInForeground: () =>
            basename(child.process).replace(/^-/, "") === basename(request.shell)
        }
      },
      catch: (cause) =>
        new TerminalError({
          operation: "spawn",
          message: cause instanceof Error ? cause.message : String(cause)
        })
    })
}
/* v8 ignore stop */
