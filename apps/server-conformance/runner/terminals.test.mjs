import assert from "node:assert/strict"
import * as fs from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { stripVTControlCharacters } from "node:util"

import { catProgram, inOrder, outcome, startComparingTerminals, until } from "./terminals.mjs"
import { childProgram, flood, observeSize, queryProgramStatus } from "./windows-terminals.mjs"

const { same } = startComparingTerminals()
const programOutput = (view) =>
  view.kinds().map((frame) => {
    if (process.platform !== "win32" || frame.type !== "output") return frame
    return { ...frame, data: stripVTControlCharacters(frame.data) }
  })

const together = { concurrency: 4 }

describe("a terminal", together, () => {
  it("runs a program, passes on what it prints and how it ends", async () => {
    const result = await same(async ({ script }) => {
      const pane = await script(
        (process.platform === "win32" ? "echo ready; " : "") +
          "read name; printf 'hello %s\\n' \"$name\"; exit 3"
      )
      const view = await pane.view()
      if (process.platform === "win32") await view.saw("ready")
      await pane.type("é😀\n")
      await view.ended()
      return { kinds: programOutput(view), inOrder: inOrder(view.frames) }
    })
    assert.equal(result.kinds.at(-1).exitCode, 3)
    assert.equal(result.inOrder, true)
  })

  it("answers with where to connect, and gives a session the terminal it already has", async () => {
    const result = await same(async ({ create }) => {
      const cat = { shell: catProgram, args: [] }
      const first = await create(cat)
      const again = await create(cat)
      return { first, isSame: first.value.terminalId === again.value.terminalId }
    })
    assert.equal(result.isSame, true)
    assert.equal(result.first.value.nextOutputSeq, 1)
  })

  it("refuses what it can't do with the same words", async () => {
    await same(async ({ create, terminals, script }) => {
      const pane = await script("cat", { sessionId: "chat:open" })
      return [
        await create({ cols: 0 }),
        await create({ attachOnly: true }),
        await outcome(terminals.connectTerminal("missing", 0, () => undefined)),
        await outcome(terminals.closeTerminal("missing")),
        await outcome(terminals.readScreen("missing", "text")),
        await outcome(terminals.closeTerminalForSession("missing")),
        await pane.send({ type: "resize", cols: 0, rows: 3 }),
        await pane.send({ type: "input", data: "x", clientSeq: 1 })
      ]
    })
  })

  it("ends at once when its shell or folder doesn't exist", async () => {
    await same(async ({ create, terminals, root }) => {
      const frames = []
      for (const [sessionId, request] of [
        ["chat:shell", { shell: join(root, "nothing") }],
        ["chat:folder", { cwd: join(root, "nothing"), shell: catProgram }]
      ]) {
        const made = await create({ sessionId, ...request })
        if (made.failure !== undefined) {
          frames.push(made)
          continue
        }
        const seen = []
        const connected = await outcome(
          terminals.connectTerminal(made.value.terminalId, 0, (frame) => seen.push(frame))
        )
        if (connected.failure === undefined) {
          await until(() => seen.some(({ type }) => type === "exit"), "the exit")
        }
        frames.push(connected.failure === undefined ? seen.at(-1).exitCode : "gone")
      }
      return frames.every((frame) => frame === 1 || frame === "gone")
    })
  })

  it("follows the size of whoever used it last", async () => {
    await same(async ({ script, terminals }) => {
      const pane = await script(
        process.platform === "win32"
          ? observeSize
          : "trap 'stty size' WINCH; stty size; while :; do sleep 0.05; done"
      )
      const view = await pane.view()
      const other = (clientSeq, frame) =>
        outcome(
          terminals.handleClientFrame(pane.terminalId, { clientId: "phone", clientSeq, ...frame })
        )
      const sizes = []
      const resized = async (size) => {
        sizes.push(size)
        if (process.platform === "win32") return view.saw(`resize${sizes.length}=${size}!`)
        const count = sizes.filter((value) => value === size).length
        return until(() => view.text().split(size).length === count + 1, "resize to " + size)
      }
      await resized("24 80")
      await pane.send({ type: "resize", cols: 100, rows: 30 })
      await resized("30 100")
      await other(1, { type: "resize", cols: 40, rows: 20 })
      await other(2, { type: "focus" })
      await resized("20 40")
      await other(3, { type: "hide" })
      await resized("30 100")
      await other(4, { type: "resize", cols: 50, rows: 25 })
      await other(5, { type: "input", data: "", claim: false })
      await other(6, { type: "input", data: "" })
      await resized("25 50")
      terminals.releaseClient(pane.terminalId, "phone")
      await resized("30 100")
      return process.platform === "win32" ? sizes : view.kinds()
    })
  })

  it("replays only what a viewer missed, and redraws when that is gone", async () => {
    await same(async ({ script }) => {
      const pane = await script(
        `echo one; read _; echo two; read _; i=0; while [ $i -lt 40 ]; do head -c 65536 /dev/zero | tr '\\0' x; i=$((i+1)); done; echo; ${process.platform === "win32" ? "printf done" : "echo done"}; read _`
      )
      const first = await pane.view()
      await first.saw("one")
      const seen = first.frames.at(-1).seq
      first.disconnect()
      await pane.type("\n")
      await until(async () => (await pane.screen()).value.includes("two"), "two")
      const second = await pane.view(seen)
      await second.saw("two")
      second.disconnect()
      await pane.type("\n")
      await until(async () => (await pane.screen()).value.includes("done"), "done")
      const third = await pane.view(1)
      await until(() => third.frames.length > 1, "the redraw")
      const [size, redraw] = third.frames
      return {
        second: second.kinds(),
        size,
        reset: redraw.reset,
        ends: redraw.data.slice(-200),
        screen: (await pane.screen()).value.slice(-100)
      }
    })
  })

  it("shows its screen as text and as something that can be drawn again", async () => {
    await same(async ({ script }) => {
      const pane = await script(
        "printf '\\033[1;31mred\\033[0m\\033[5;5Hthere\\033]8;;https://a.b\\007link\\033]8;;\\007'; read _"
      )
      await until(async () => (await pane.screen()).value.includes("link"), "the link")
      return [await pane.screen("text"), await pane.screen("vt")]
    })
  })

  it("answers a program that asks about the terminal while nobody watches", async () => {
    await same(async ({ script }) => {
      const pane = await script(
        "stty raw -echo; printf '\\033[6n'; answer=$(dd bs=1 count=6 2>/dev/null); stty -raw echo; printf 'got %s' \"$answer\" | tr '\\033' E; read _"
      )
      await until(async () => (await pane.screen()).value.includes("got"), "the answer")
      return pane.screen()
    })
  })

  it("clears what's on screen", async () => {
    await same(async ({ script }) => {
      const pane = await script("echo before; read _; echo after; read _")
      const view = await pane.view()
      await view.saw("before")
      if (process.platform === "win32") await view.saw("\x1b[?25h")
      const before = view.text()
      const cleared = await pane.send({ type: "clear" })
      await sleep(500)
      const kinds = process.platform === "win32" ? view.text().slice(before.length) : view.kinds()
      if (process.platform === "win32") assert.equal(kinds, "\x1b[3J")
      return { cleared, screen: await pane.screen(), kinds }
    })
  })
})

describe("closing terminals", together, () => {
  it("stops the program and everything it started", async () => {
    const result = await same(async ({ script, terminals, create }) => {
      const pane = await script(
        process.platform === "win32" ? childProgram : "sleep 300 & echo child $!; wait"
      )
      const view = await pane.view()
      await view.saw("child")
      const child = Number(/child (\d+)/.exec(view.text())[1])
      const closed = await outcome(terminals.closeTerminal(pane.terminalId))
      await view.ended()
      if (process.platform === "win32") await until(() => isGone(child), "child exit")
      const again = await create({ shell: catProgram })
      return {
        closed,
        isChildGone: isGone(child),
        afterwards: await pane.type("x"),
        isNew: again.value.terminalId !== pane.terminalId
      }
    })
    assert.equal(result.isChildGone, true)
    assert.equal(result.isNew, true)
  })

  it("saves its terminals when it's told to stop", async () => {
    await same(async ({ open, runner, root }) => {
      await open({ shell: catProgram })
      const child = runner.process.child
      const running = child.pid
      if (process.platform === "win32") {
        await runner.saveTerminals()
        runner.close()
      } else process.kill(running, "SIGTERM")
      await runner.process.exited
      const [entry] = JSON.parse(
        fs.readFileSync(join(root, "data/terminal-buffers.json"), "utf8")
      ).terminals
      return { closed: entry.closed, launch: entry.launch }
    })
  })

  it("closes by session whatever the letter case, and counts by prefix", async () => {
    await same(async ({ script, terminals }) => {
      for (const sessionId of ["Chat-A:1", "Chat-A:2", "Chat-B:1"]) {
        await script("cat", { sessionId })
      }
      return [
        await outcome(terminals.closeTerminalForSession("CHAT-b:1")),
        await outcome(terminals.closeTerminalForSession("CHAT-b:1")),
        await outcome(terminals.closeTerminalsForSessionPrefix("chat-a:")),
        await outcome(terminals.closeTerminalsForSessionPrefix("chat-a:"))
      ]
    })
  })

  it("closes from a viewer, and keeps an ended terminal until its viewers leave", async () => {
    await same(async ({ script }) => {
      const pane = await script("exit 0; read _")
      const view = await pane.view().catch(() => undefined)
      if (view !== undefined) await view.ended()
      const other = await script("cat", { sessionId: "chat:other" })
      const closed = await other.send({ type: "close" })
      return { closed, after: await other.screen() }
    })
  })
})

const isGone = (pid) => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

describe("busy terminals", together, () => {
  it("keeps every byte of a flood, and of a long paste", async () => {
    await same(async ({ script }) => {
      const pane = await script(
        process.platform === "win32"
          ? flood
          : "stty raw -echo; echo ready; head -c 300000 | cksum; i=0; while [ $i -lt 30000 ]; do echo line $i; i=$((i+1)); done; echo finished"
      )
      const view = await pane.view()
      await view.saw("ready")
      await pane.type("0123456789".repeat(30_000))
      await view.ended()
      if (process.platform === "win32") {
        assert.equal(view.kinds().at(-1).exitCode, 0)
        assert.match(view.text(), /finished/)
      }
      return { kinds: programOutput(view), inOrder: inOrder(view.frames) }
    })
  })

  it("runs many at once", async () => {
    await same(async ({ script }) => {
      const numbers = Array.from({ length: 24 }, (_, at) => at)
      const panes = await Promise.all(
        numbers.map((at) =>
          script(
            (process.platform === "win32" ? "echo ready; " : "") +
              `read x; echo ${at} $x; exit ${at}`,
            { sessionId: `many:${at}` }
          )
        )
      )
      const views = await Promise.all(panes.map((pane) => pane.view()))
      if (process.platform === "win32") await Promise.all(views.map((view) => view.saw("ready")))
      await Promise.all(panes.map((pane) => pane.type("go\n")))
      await Promise.all(views.map((view) => view.ended()))
      return views.map(programOutput)
    })
  })
})

describe("titles and activity", together, () => {
  it("tells the server the title once it settles", async () => {
    const shown = await same(async ({ script, titles }) => {
      const pane = await script(
        "printf '\\033]0;✳ Claude\\007'; read _; printf '\\033]0;⠋ Working\\007'; read _; printf '\\033]133;D\\007\\033]0;~/x\\007'; read _"
      )
      await until(() => titles.length === 1, "the first title")
      await pane.type("\n")
      await until(() => titles.length === 2, "the second title")
      await pane.type("\n")
      await until(() => titles.length === 3, "no title")
      return titles
    })
    assert.equal(shown[0][1].title, "Claude")
    assert.equal(shown[1][1].activity, "working")
  })

  it("keeps what programs report about themselves, and answers what it understands", async () => {
    await same(async ({ script, titles, terminals }) => {
      const pane = await script(
        "printf '\\033]7501;id=a:state=working\\007\\033]7501;id=b/c:state=blocked\\007'; read _; printf '\\033]7501;state=clear:id=b\\007'; read _; " +
          (process.platform === "win32"
            ? "read _"
            : "stty raw -echo; printf '\\033]7501;?\\007'; dd bs=1 count=79 2>/dev/null | tr '\\033\\007' 'EB'; stty -raw; read _")
      )
      const view = await pane.view()
      await until(() => titles.length === 1, "blocked")
      await pane.type("\n")
      await until(() => titles.length === 2, "working")
      if (process.platform === "win32")
        return { titles, answer: await queryProgramStatus(terminals, until) }
      await pane.type("\n")
      await view.saw("authB")
      return { titles, answer: view.text().slice(-90) }
    })
  })
})

describe("terminals the server runs itself", together, () => {
  it("shows their output, passes on typing and sizes, and stops them", async () => {
    await same(async ({ terminals }) => {
      const calls = []
      const handle = terminals.registerExternalTerminal(
        { terminalId: "run-1", sessionId: "run:1", normalizeNewlines: true },
        {
          write: (data) => calls.push(["write", data]),
          resize: (cols, rows) => calls.push(["resize", cols, rows]),
          kill: () => calls.push(["kill"]),
          stop: async () => calls.push(["stop"])
        }
      )
      handle.output("one\ntwo\r\n\nthree")
      const frames = []
      await outcome(terminals.connectTerminal("run-1", 0, (frame) => frames.push(frame)))
      const send = (clientSeq, frame) =>
        outcome(terminals.handleClientFrame("run-1", { clientId: "mac", clientSeq, ...frame }))
      await send(1, { type: "resize", cols: 90, rows: 20 })
      await send(2, { type: "input", data: "typed" })
      await until(() => calls.length === 2, "typing")
      const attached = await outcome(
        terminals.createTerminal({ sessionId: "run:1", cwd: "/", cols: 1, rows: 1 })
      )
      handle.exit(4)
      await until(() => frames.some(({ type }) => type === "exit"), "the exit")
      const late = await send(3, { type: "input", data: "late" })
      const closed = await outcome(terminals.closeTerminalForSession("run:1"))
      return {
        calls,
        frames,
        attached,
        late,
        closed,
        after: await outcome(terminals.readScreen("run-1", "text"))
      }
    })
  })

  it("replaces a session's last one, and forgets one that is removed", async () => {
    await same(async ({ terminals }) => {
      const process = { write: () => undefined, resize: () => undefined, kill: () => undefined }
      const start = (terminalId) =>
        terminals.registerExternalTerminal({ terminalId, sessionId: "run:2" }, process)
      start("run-a").output("a\nb")
      const second = start("run-b")
      const replaced = await outcome(terminals.readScreen("run-a", "text"))
      const closed = await outcome(terminals.closeTerminal("run-b"))
      start("run-c")
      second.remove()
      const kept = await outcome(terminals.readScreen("run-c", "text"))
      return { replaced, closed, kept }
    })
  })
})

const answeringOnce = () => {
  const asked = []
  const terminalEnvironment = (env) => {
    asked.push(env.TERM)
    if (asked.length === 1) return { ...env, GIVEN: "by the server" }
    throw new Error("No variables today")
  }
  return { hooks: { terminalEnvironment } }
}

describe("the shell's surroundings", together, () => {
  for (const shell of ["/bin/sh", "/bin/bash", "/bin/zsh"].filter(fs.existsSync)) {
    it(`gives ${shell} the same variables and arguments`, async () => {
      await same(async ({ open, home }) => {
        fs.writeFileSync(join(home, ".zshrc"), "PS1='ready> '\n")
        const env = { EXTRA: "yes", OSC7577_TOKEN: "old", ZDOTDIR: undefined }
        const pane = await open({ shell }, env)
        const listing = join(home, "variables")
        await until(async () => (await pane.screen()).value !== "", "a prompt")
        await pane.type(`env | sort > ${listing}.part; mv ${listing}.part ${listing}\n`)
        await until(() => fs.existsSync(listing), "the variables")
        return fs
          .readFileSync(listing, "utf8")
          .replace(/OSC7577_TOKEN=.+/, "OSC7577_TOKEN=<token>")
          .split("\n")
          .filter(
            (line) =>
              !/^(__CF|SECURITYSESSIONID|XPC_|NoDefaultCurrentDirectoryInExePath)/.test(line)
          )
      })
    })
  }

  it("asks the server for the variables to use, and says why it couldn't start", async () => {
    await same(async ({ script, create }) => {
      const pane = await script('printf "%s" "$GIVEN"; read _')
      const view = await pane.view()
      await view.saw("by the server")
      return create({ sessionId: "chat:refused" })
    }, answeringOnce)
  })
})
