import assert from "node:assert/strict"
import * as fs from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"

import { outcome, startComparingTerminals, until } from "./terminals.mjs"

const { same } = startComparingTerminals()
const together = { concurrency: 4 }

const saved = (root) =>
  JSON.parse(fs.readFileSync(join(root, "data/terminal-buffers.json"), "utf8"))

const entry = (terminalId, more) => ({
  terminalId,
  sessionId: `chat:${terminalId}`,
  nextOutputSeq: 5,
  closed: false,
  external: false,
  ...more
})

const reporting = `#!/bin/sh
encoded() { printf '%s' "$1" | base64 | tr -d '\\n'; }
report() {
  body="pid=$$:time=$(date +%s):argv=$(encoded /bin/sh),$(encoded -c),$(encoded 'echo resumed; cat')"
  mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | shasum -a 256 | cut -c1-64)
  printf '\\033]7577;%s:mac=%s\\007' "$body" "$mac"
}
report
printf reported
while sleep 1; do report; done
`

describe("terminals across restarts", together, () => {
  it("saves what's open and starts it again with its history", async () => {
    const progress = []
    const result = await same(async (setting) => {
      const { script, runner, root, start } = setting
      fs.mkdirSync(join(root, "inside"))
      const location =
        process.platform === "win32" ? pathToFileURL(root).href : "file://host" + root
      const pane = await script(
        `printf '\\033]7;${location}/inside\\007'; echo shown; basename "$PWD"; cat`,
        { sessionId: "chat:kept", cols: 70, rows: 20 }
      )
      await until(async () => (await pane.screen()).value.includes("case"), "output")
      await runner.saveTerminals()
      const before = saved(root)
      runner.close()
      await runner.process.exited

      const next = start({
        hooks: { onTerminalsRestoring: (...counts) => progress.push(counts) }
      })
      await next.started
      const frames = []
      const { terminalId, nextOutputSeq } = before.terminals[0]
      await until(
        async () =>
          (await outcome(next.terminals.connectTerminal(terminalId, 0, (f) => frames.push(f))))
            .failure === undefined,
        "the terminal"
      )
      const text = () => frames.map(({ data = "" }) => data).join("")
      await until(() => text().includes("shown\r\ninside"), "the program again")
      const kept = await outcome(next.terminals.readScreen(terminalId, "text"))
      const isTaken = !fs.existsSync(join(root, "data/terminal-buffers.json"))
      next.close()
      await next.process.exited
      delete before.terminals[0].nextOutputSeq
      return { before, kept, isTaken, grew: nextOutputSeq > 1, reset: frames[1].reset }
    })
    assert.match(result.kept.value, /shown[\s\S]*shown/)
    assert.deepEqual(progress.filter(([completed]) => completed === 1).length, 2)
  })

  for (const shell of ["/bin/zsh", "/bin/sh"].filter(fs.existsSync)) {
    const isKnown = (terminal) => shell !== "/bin/zsh" || terminal.resume !== undefined

    it(`starts the program a ${shell} was running again, when the program asked for that`, async () => {
      const result = await same(async ({ open, runner, root, home, start }) => {
        fs.writeFileSync(join(home, ".zshrc"), "PS1='ready> '\n")
        const program = join(root, "program")
        fs.writeFileSync(program, reporting, { mode: 0o755 })
        const pane = await open({ shell })
        await until(async () => (await pane.screen()).value !== "", "a prompt")
        await pane.type(`${program}\n`)
        await until(async () => (await pane.screen()).value.includes("reported"), "the report")
        const saveAndLook = async () => {
          await sleep(300)
          await runner.saveTerminals()
          return isKnown(saved(root).terminals[0])
        }
        await until(saveAndLook, "the program to be known")
        const { resume } = saved(root).terminals[0]
        runner.close()
        await runner.process.exited

        const next = start()
        await next.started
        const screen = () => outcome(next.terminals.readScreen(pane.terminalId, "text"))
        const isBack = async () => {
          const { value = "" } = await screen()
          return resume === undefined ? value.split("$").length > 2 : value.includes("resumed")
        }
        await until(isBack, "the program again")
        next.close()
        await next.process.exited
        return { ...resume, uid: typeof resume?.uid }
      })
      assert.equal(result.uid, shell === "/bin/zsh" ? "number" : "undefined")
    })
  }

  it("shows ended and external terminals again without running them", async () => {
    await same(async ({ root, start, runner }) => {
      runner.close()
      await runner.process.exited
      const file = join(root, "data/terminal-buffers.json")
      fs.writeFileSync(
        file,
        JSON.stringify({
          version: 3,
          terminals: [
            entry("closed", { closed: true, exitCode: 2, screen: "bye" }),
            entry("external", { external: true, screen: "ran", cols: 30, rows: 5 }),
            entry("old", { frames: [{ type: "output", seq: 4, data: "older" }] })
          ]
        })
      )
      const next = start()
      await next.started
      const seen = {}
      for (const id of ["closed", "external", "old"]) {
        const frames = []
        const connected = await outcome(
          next.terminals.connectTerminal(id, 4, (frame) => frames.push(frame))
        )
        await sleep(50)
        const screen = await outcome(next.terminals.readScreen(id, "text"))
        const attached = await outcome(
          next.terminals.createTerminal({
            sessionId: `chat:${id}`,
            cwd: root,
            cols: 9,
            rows: 9,
            attachOnly: true
          })
        )
        seen[id] = { connected: connected.failure ?? "yes", frames, screen, attached }
      }
      next.close()
      await next.process.exited
      return { seen, after: saved(root) }
    })
  })
})
