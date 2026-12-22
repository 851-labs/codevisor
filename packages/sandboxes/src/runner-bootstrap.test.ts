import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { promisify } from "node:util"

import { expect, it } from "vitest"

import {
  installRunnerRequest,
  joinRunnerRequest,
  runnerWorkRequest,
  startRunnerRequest,
  updateRunnerRequest
} from "./runner-bootstrap.js"

it.each([
  ["install", installRunnerRequest("https://example.org/runner")],
  ["join", joinRunnerRequest("invite", "sandbox", "test")],
  ["wake", startRunnerRequest()],
  [
    "update",
    updateRunnerRequest(
      { archiveBase: "https://example.org/runner", version: "0.1.1" },
      "device",
      true
    )
  ],
  ["save work", runnerWorkRequest({ sandboxId: "sandbox" })]
] as const)(
  "leaves the provider's root directory before switching users to %s",
  async (_, request) => {
    const home = await realpath(tmpdir())
    const shell = [
      "id() { echo 0; }",
      'getent() { echo "codevisor:x:1000:1000::$HOME:/bin/sh"; }',
      "runuser() { pwd -P; }",
      request.script
    ].join("\n")
    const { stdout } = await promisify(execFile)("sh", ["-c", shell], {
      env: { ...process.env, HOME: home }
    })
    expect(new Set(stdout.trim().split("\n"))).toEqual(new Set([home]))
  }
)
