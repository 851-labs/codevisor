import { ago } from "./world.mjs"

const stages = ["create", "boot", "install", "sync", "clone"]
export const sandboxLog = [
  "Allocated a Linux machine on Orchard",
  "Started the system image",
  "Installed Codevisor",
  "Synced project settings",
  "Cloning the project repository"
]

export function newSandbox(body, mode) {
  const state = { failed: "failed", prepared: "ready" }[mode] ?? "cloning"
  return {
    id: body.id,
    provider: "orchard",
    accountId: "orchard",
    name: "Linux",
    profileId: body.profileId,
    projectId: body.projectId,
    projectName: body.projectName,
    harnessId: body.harnessId,
    state,
    plan: stages,
    createdAt: ago(15),
    steps: stages.map((stage, i) => ({
      stage,
      startedAt: ago(15 - i * 3),
      ...(i < 4 || state === "ready" ? { endedAt: ago(12 - i * 3) } : {})
    })),
    cloneProgress: sandboxLog.at(-1),
    ...(state === "failed" && { error: "Could not clone the private repository." })
  }
}

export function worktreeActivity(mode) {
  return {
    id: "worktree.setup:ledger",
    kind: "worktree.setup",
    state: mode,
    createdAt: ago(12),
    lines: ["Preparing worktree for ledger", "Checking out branch-1"],
    ...(mode === "failed" && { message: "No room on the sample machine.", durationMs: 12000 })
  }
}

export function githubAnswer(path) {
  if (path === "/v1/projects/clone-access") return { ok: false, code: "auth_failed" }
  if (path === "/v1/git/auth/status")
    return {
      host: "github.com",
      provider: "github",
      supported: true,
      cliInstalled: true,
      signedIn: false
    }
  if (path === "/v1/git/auth/login" || path === "/v1/git/auth/login/sample")
    return {
      id: "sample",
      host: "github.com",
      provider: "github",
      state: "waiting",
      userCode: "DEMO-CODE",
      verificationUrl: "https://example.org/device"
    }
  return undefined
}

export const launchTours = {
  ...Object.fromEntries(
    ["harnesses", "projects", "models", "ready"].map((step) => {
      const name = "launch-" + step
      return [
        name,
        { device: name, shots: { [name]: step === "ready" ? [["await", "Get Started"]] : [] } }
      ]
    })
  ),
  ...Object.fromEntries(
    ["git", "folder", "disk", "account", "harness", "keyboard"].map((name) => [
      "setup-" + name,
      { shots: { ["setup-" + name]: [["say", "prompt " + name]] } }
    ])
  ),
  "setup-github": {
    machines: { "this-mac": { github: true } },
    shots: {
      "setup-github": [
        ["say", "prompt github"],
        ["await", "DEMO-CODE"]
      ]
    }
  }
}
