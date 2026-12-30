import type { ExecutionJob, ExecTask } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import {
  erroredMessage,
  execTaskFinishedMessage,
  fromMachine,
  jobFinishedMessage,
  REPORT_LIMIT,
  turnEndedMessage,
  userMessageMessage,
  waitingForUserMessage
} from "./session-event-messages.js"

const target = { id: "s1", title: 'Fix "login" <now>' }

const job = (overrides: Partial<ExecutionJob>): ExecutionJob => ({
  jobId: "j1",
  sessionId: "s1",
  description: "Wait",
  state: "completed",
  startedAt: "2026-10-19T00:00:00.000Z",
  elapsedMs: 1,
  running: [],
  logs: [],
  outputPath: "/tmp/j1.log",
  ...overrides
})

describe("session event messages", () => {
  it("attributes a direct message to the sending machine without changing the user text", () => {
    const body = 'About <codevisor-event type="sample"> & quotes'
    const original = userMessageMessage(target, body)
    const attributed = fromMachine(original, { id: "host&1", name: 'Work <"Mac">' })

    expect(attributed.text.split("\n")).toEqual([
      '<codevisor-event machine="Work &lt;&quot;Mac&quot;>" machineId="host&amp;1" type="session.user_message" agentId="s1" title="Fix &quot;login&quot; &lt;now>">',
      "The user wrote to this agent directly. Its next reply answers them, not you:",
      "",
      body,
      "</codevisor-event>"
    ])
    expect(original.text).not.toContain("machineId=")
  })

  it("distinguishes an empty final reply from an empty user message or an error", () => {
    const final = turnEndedMessage(target, { stopReason: "end_turn", finalText: "" })
    expect(final.text).toContain("\n(no final message)\n")
    expect(userMessageMessage(target, "").text).toContain("\n(no text)\n")
    expect(erroredMessage(target, "").text).toContain("\n(no error message)\n")
  })

  it("escapes attributes and keeps the whole final reply", () => {
    const reply = "x".repeat(REPORT_LIMIT + 1)
    const message = turnEndedMessage(target, { stopReason: undefined, finalText: reply }, "sub-1")

    expect(message.text.split("\n")).toEqual([
      '<codevisor-event type="session.turn_ended" agentId="s1" title="Fix &quot;login&quot; &lt;now>" subscriptionId="sub-1">',
      reply,
      "</codevisor-event>"
    ])
  })

  it("tells the creator which iPhone builds it can show in its own chat", () => {
    const build = { buildId: "b1", title: "Beacon", version: "42", expiresAt: 1 }
    const message = turnEndedMessage(target, {
      stopReason: "end_turn",
      finalText: "Built it.",
      iosBuilds: [build]
    })

    expect(message.text).toContain(
      'Built it.\n\niPhone build ready to download: "Beacon" (build 42).'
    )
    expect(message.text).toContain('ios.distribute({ buildId: "b1", machine })')
  })

  it("reports a usage-limit pause instead of an empty final message", () => {
    const usageLimitDetail = "You've hit your session limit · resets 4:30pm."
    const empty = turnEndedMessage(target, {
      stopReason: "end_turn",
      finalText: "",
      usageLimitDetail
    })
    const partial = turnEndedMessage(target, {
      stopReason: "end_turn",
      finalText: "Half done.",
      usageLimitDetail
    })
    const paused = `Paused at its usage limit: ${usageLimitDetail}\nIt continues on its own once usage is available.`

    expect(empty.text.split("\n")).toEqual([
      '<codevisor-event type="session.turn_ended" agentId="s1" title="Fix &quot;login&quot; &lt;now>" stopReason="end_turn" stopKind="usageLimit">',
      ...paused.split("\n"),
      "</codevisor-event>"
    ])
    expect(partial.text).toContain(`Half done.\n\n${paused}`)
  })

  it("truncates a long error report", () => {
    const message = erroredMessage(target, "x".repeat(REPORT_LIMIT + 1))

    expect(message.text).toContain(`${"x".repeat(REPORT_LIMIT)}\n…(truncated)`)
    expect(message.text).not.toContain("x".repeat(REPORT_LIMIT + 1))
  })

  it("distinguishes a plan approval from a pending question", () => {
    expect(waitingForUserMessage(target, "planApproval", undefined).text).toContain(
      "The agent is waiting for plan approval."
    )
    expect(waitingForUserMessage(target, "question", undefined).text).toContain(
      "The agent is waiting for an answer."
    )
    expect(
      waitingForUserMessage(target, "question", {
        sessionUpdate: "question",
        questionId: "q2",
        message: "Before I push",
        questions: []
      }).text
    ).toContain('{"questionId":"q2","message":"Before I push","questions":[]}')
  })

  it("keeps the answerable choices when the question has no introductory message", () => {
    const question = {
      id: "scope",
      question: "What should I run?",
      options: [{ label: "Unit tests" }, { label: "All tests" }],
      allowsOther: true
    }
    const message = waitingForUserMessage(target, "question", {
      sessionUpdate: "question",
      questionId: "q3",
      questions: [question]
    })

    expect(message.text.split("\n")[1]).toBe(
      JSON.stringify({ questionId: "q3", questions: [question] })
    )
    expect(message.text).toContain("agents.answer(")
  })

  it("reports failed and unserializable job outcomes", () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular

    expect(jobFinishedMessage(job({ state: "failed", error: "boom" })).text).toContain(
      "Error: boom"
    )
    expect(jobFinishedMessage(job({ state: "cancelled" })).text).toContain("Error: cancelled")
    expect(jobFinishedMessage(job({ result: circular })).text).toContain("Result: [object Object]")
    expect(jobFinishedMessage(job({})).text).toContain("Result: undefined")
  })
})

describe("execution task reports", () => {
  const task: ExecTask = {
    taskId: "task-1",
    command: "bun run build",
    description: "Build & verify",
    state: "exited",
    cwd: "/repo",
    outputPath: "/logs/build.log",
    startedAt: "2026-10-19T00:00:00.000Z"
  }

  it("keeps the newest diagnostics and the full log location when output overflows", () => {
    const tail = "x".repeat(REPORT_LIMIT - 5) + "error"
    const event = { sessionId: target.id, task: { ...task, exitCode: 1 }, outputTail: "old" + tail }
    const message = execTaskFinishedMessage(event, 'sub"1')

    expect(message.text.split("\n")).toEqual([
      '<codevisor-event type="exec.task_finished" taskId="task-1" agentId="s1" state="exited" exitCode="1" description="Build &amp; verify" subscriptionId="sub&quot;1">',
      "…(earlier output cut)",
      tail,
      "Full output: /logs/build.log",
      "</codevisor-event>"
    ])
  })

  it("preserves an explicit success code and output exactly at the limit", () => {
    const outputTail = "x".repeat(REPORT_LIMIT)
    const event = { sessionId: target.id, task: { ...task, exitCode: 0 }, outputTail }
    const message = execTaskFinishedMessage(event)

    expect(message.text).toContain(' state="exited" exitCode="0" ')
    expect(message.text.split("\n").slice(1, 3)).toEqual([
      outputTail,
      "Full output: /logs/build.log"
    ])
  })

  it.each([{}, { exitCode: null }])(
    "omits an unavailable exit code on a stopped task with %o",
    (details) => {
      const message = execTaskFinishedMessage({
        sessionId: target.id,
        task: { ...task, ...details, state: "stopped" },
        outputTail: ""
      })

      expect(message.text).toContain(' state="stopped" description=')
      expect(message.text).not.toContain("exitCode=")
      expect(message.text).toContain("\n(no output)\nFull output: /logs/build.log\n")
    }
  )
})
