import { execFile } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { expect, it, onTestFinished } from "vitest"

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

it("checks out the pushed branch of a fresh replacement before launching the runner", async () => {
  const home = await mkdtemp(join(tmpdir(), "join-runner-"))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const project = join(home, ".codevisor/project")
  const bin = join(home, ".codevisor/runner/bin")
  await mkdir(bin, { recursive: true })
  await mkdir(project, { recursive: true })
  const exec = promisify(execFile)
  const git = (...args: string[]) => exec("git", args, { cwd: project })
  await git("init", "-b", "codevisor/project")
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "base"
  )
  await git("remote", "add", "origin", "https://github.com/example/test.git")
  const branch = "feature/that's-pushed"
  await git("update-ref", "refs/remotes/origin/" + branch, "HEAD")
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "unpublished"
  )
  await writeFile(join(bin, "codevisor-runner"), "#!/bin/sh\nexit 0\n", { mode: 0o700 })
  const request = joinRunnerRequest("invite", "sandbox", "test", {}, [
    "deleted",
    branch,
    "codevisor/project"
  ])
  const data = join(home, ".codevisor/runner-data")
  await mkdir(data)
  await writeFile(join(data, "runner.json"), "{}")
  await writeFile(join(bin, "flock"), "#!/bin/sh\nexit 0\n", { mode: 0o700 })
  const script = request.script
  await exec("sh", ["-ec", "id() { echo 1; }\n" + script], {
    env: { ...process.env, HOME: home, PATH: bin + ":" + process.env.PATH }
  })
  expect((await git("branch", "--show-current")).stdout.trim()).toBe(branch)
  expect((await git("log", "-1", "--format=%s")).stdout.trim()).toBe("base")
})

it("verifies the media archive with core and network packages for installs and updates", () => {
  const base = "https://example.org/runner"
  for (const request of [
    installRunnerRequest(base),
    updateRunnerRequest({ archiveBase: base, version: "1" }, "device", true)
  ]) {
    expect(request.script).toContain('download "-media" & media=$!')
    expect(request.script).toContain('for pid in "$core" "$net" "$media"')
  }
})

it("restores the last working runner when an updater disappears during the swap", async () => {
  const home = await mkdtemp(join(tmpdir(), "restore-runner-"))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const root = join(home, ".codevisor")
  const data = join(root, "runner-data")
  await mkdir(data, { recursive: true })
  await writeFile(join(data, "runner.json"), "{}")
  for (const [dir, version] of [
    ["runner.pending", "verified"],
    ["runner", "unverified"]
  ] as const) {
    const bin = join(root, dir, "bin")
    await mkdir(bin, { recursive: true })
    await writeFile(
      join(bin, "codevisor-runner"),
      `#!/bin/sh
rm "$2/runner.json"
echo ${version} >&3
`,
      { mode: 0o700 }
    )
  }
  if (process.platform === "darwin") {
    await writeFile(
      join(home, "flock"),
      '#!/bin/sh\nif [ "$2" = "-o" ]; then shift 3; exec "$@"; fi\nexit 0\n',
      { mode: 0o700 }
    )
  }
  const script = "id() { echo 1; }\nexec 3>&1\n" + startRunnerRequest().script
  const { stdout } = await promisify(execFile)("sh", ["-ec", script], {
    env: { ...process.env, HOME: home, PATH: home + ":" + process.env.PATH }
  })
  expect(stdout.trim().split("\n")).toEqual(["stopped", "verified"])
})
