import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { generateDeviceKeyPair, toBase64Url } from "@codevisor/cloud-crypto"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { expect, it, onTestFinished } from "vitest"

import { expectPrivateFile } from "./private-file.js"
import { removeSoon } from "./removing.js"
import { openCloud, type CloudAnswer } from "./stand-in-cloud.js"
import { environmentOf, prepareRepository, runSandbox, writeScript } from "./stand-in-sandbox.js"
import { windowsStandIn } from "./windows-stand-ins.js"

const TOKEN = "a-long-single-use-invitation-token"
const REPOSITORY = "https://github.com/team/shop"
const REAL_GIT =
  execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"])
    .toString()
    .split(/\r?\n/)[0] ?? ""

const setup = {
  chatKey: toBase64Url(new Uint8Array(32)),
  credentialId: "credential",
  accountId: "shared-account",
  projectId: "project-1",
  projectName: "Scratch",
  createdAt: "2026-12-21T12:00:00.000Z"
}

const freshMachine = async (answer: CloudAnswer) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "cvs-provision-")))
  onTestFinished(() => removeSoon(base))
  const home = join(base, "home")
  const data = join(home, ".codevisor/runner-data")
  for (const path of [home, join(base, "bin")]) mkdirSync(path)
  const cloud = await openCloud()
  cloud.answers.push(({ path, body }) => {
    if (path === "/api/machine/invites/redeem") {
      return body["token"] === TOKEN
        ? { value: { key: cloud.enroll(String(body["deviceId"]), String(body["publicKey"])) } }
        : { status: 410, value: { error: "This invite was already used" } }
    }
    return path === "/api/machine/sandboxes/box-1/runner-setup" ? answer : undefined
  })
  const enrollment = {
    sandboxId: "box-1",
    name: "Box",
    inviteCode: `cvi1.${Buffer.from(cloud.url).toString("base64url")}.${TOKEN}`
  }
  const provision = (more: object = {}) =>
    runSandbox(base, ["--data-dir", data, "--provision"], {
      input: JSON.stringify({ ...enrollment, ...more })
    })
  const assignment = () => JSON.parse(readFileSync(join(data, "runner.json"), "utf8"))
  const git = (...words: ReadonlyArray<string>) =>
    execFileSync(REAL_GIT, ["-C", join(home, ".codevisor/project"), ...words])
      .toString()
      .trim()
  return { base, home, data, cloud, provision, assignment, git }
}

it("joins the account and starts an empty project", async () => {
  const { home, data, provision, assignment, git, cloud } = await freshMachine({ value: setup })

  expect(await provision()).toEqual({ code: 0, output: "" })
  const stored = assignment()
  expect(stored).toEqual({
    name: "Box",
    serverUrl: cloud.url,
    deviceId: expect.any(String),
    publicKey: expect.any(String),
    secretKey: expect.any(String),
    apiKey: expect.any(String),
    chatKey: setup.chatKey,
    project: {
      sandboxId: "box-1",
      id: "project-1",
      name: "Scratch",
      createdAt: setup.createdAt,
      folderPath: join(home, ".codevisor/project"),
      harnessId: "codex",
      accountId: "shared-account",
      credentialId: "credential"
    }
  })
  expectPrivateFile(join(data, "runner.json"))
  expect(git("log", "--format=%an <%ae> %s", "main")).toBe(
    "Codevisor <codevisor@localhost> Start sandbox project"
  )

  const again = await provision()
  expect([again.code, again.output]).toEqual([1, "This machine already has a sandbox assignment\n"])
  expect(assignment()).toEqual(stored)
})

it("explains a setup the cloud refuses", async () => {
  const { provision, data } = await freshMachine({ status: 403, value: { error: "No" } })

  expect((await provision({ name: "" })).output).toBe("The sandbox setup needs name\n")
  expect((await provision({ inviteCode: "nonsense" })).output).toBe(
    "not a Codevisor machine invite code\n"
  )
  expect(await provision()).toEqual({ code: 1, output: "Cloud refused runner setup (403)\n" })
  expect(existsSync(join(data, "runner.json"))).toBe(false)
})

it("clones the project with a sign-in only Git's helper can read", async () => {
  const machine = await freshMachine({
    value: {
      ...setup,
      projectName: "Shop",
      repoUrl: REPOSITORY,
      gitToken: "clone-token",
      harnessId: "claude-code"
    }
  })
  const remote = join(machine.base, "remote")
  mkdirSync(remote)
  prepareRepository(remote)
  if (process.platform === "win32") {
    windowsStandIn(
      join(machine.base, "bin"),
      "git",
      new URL("./windows-clone.mjs", import.meta.url),
      {
        REAL_GIT,
        REMOTE: remote,
        REPOSITORY
      }
    )
  } else {
    writeScript(
      join(machine.base, "bin/git"),
      [
        `case " $* " in *" clone "*)`,
        `  env > "${machine.base}/clone.env"`,
        `  printf 'protocol=https\\nhost=github.com\\npath=team/shop\\n\\n' | "${REAL_GIT}" credential fill > "${machine.base}/credential"`,
        `  exec env GIT_ALLOW_PROTOCOL=file "${REAL_GIT}" -c "url.file://${remote}.insteadOf=${REPOSITORY}" "$@" ;;`,
        `esac`,
        `exec "${REAL_GIT}" "$@"`
      ].join("\n")
    )
  }

  expect(await machine.provision()).toEqual({ code: 0, output: "" })
  expect(readFileSync(join(machine.base, "credential"), "utf8")).toContain(
    "username=x-access-token\npassword=clone-token\n"
  )
  const given = readFileSync(join(machine.base, "clone.env"), "utf8")
  expect(given).toContain("GIT_ALLOW_PROTOCOL=https")
  expect(given).not.toContain("clone-token")
  expect(machine.git("branch", "--show-current")).toBe("codevisor/project-1")
  expect(machine.git("remote", "get-url", "origin")).toBe(REPOSITORY)
  expect(machine.git("config", "--local", "include.path")).toBe(
    join(machine.data, "git/github.config")
  )
  expect(readFileSync(join(machine.home, ".codevisor/project/README.md"), "utf8")).toBe("# Shop\n")
  expect(machine.assignment().project).toMatchObject({
    repoUrl: REPOSITORY,
    harnessId: "claude-code"
  })
})

it("brings back saved work sealed for this machine", async () => {
  const { base, home, data, cloud, provision, assignment, git } = await freshMachine({
    value: setup
  })
  await provision()
  const { deviceId, publicKey } = assignment()
  const folder = join(home, ".codevisor/project")
  const env = {
    ...environmentOf(base, home, join(base, "bin")),
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.invalid"
  }
  const commit = (...words: ReadonlyArray<string>) =>
    execFileSync(REAL_GIT, ["-C", folder, ...words], { env })
      .toString()
      .trim()

  writeFileSync(join(folder, "note.txt"), "unfinished work")
  const head = git("rev-parse", "HEAD")
  git("add", "-A")
  const snapshot = commit("commit-tree", git("write-tree"), "-p", head, "-m", "saved")
  git("update-ref", "refs/codevisor/archived/saved-work", snapshot)
  git("bundle", "create", join(base, "work.bundle"), "refs/codevisor/archived/saved-work")
  git("update-ref", "-d", "refs/codevisor/archived/saved-work")
  git("reset", "--hard", "-q", "HEAD")
  rmSync(join(folder, "note.txt"), { force: true })

  const bundle = readFileSync(join(base, "work.bundle")).toString("base64")
  const saved = {
    format: 1,
    sandboxId: "old-box",
    workspaceId: "space-1",
    work: { branch: "main", head, snapshot, bundle }
  }
  const sender = generateDeviceKeyPair()
  const sealed = JSON.stringify(
    sealForDevices(
      sender.secretKey,
      [{ deviceId, publicKey }],
      new TextEncoder().encode(JSON.stringify(saved))
    )
  )
  cloud.answers.unshift(({ method, path }) =>
    method === "POST" && path === "/api/machine/sandbox-archives/old-box/claim"
      ? { value: { sealed } }
      : undefined
  )
  const restore = (wanted: object) =>
    runSandbox(base, ["--data-dir", data, "--saved-work"], { input: JSON.stringify(wanted) })

  expect((await restore({ sandboxId: "box-1" })).output).toBe(
    "Restoring saved work needs archivedId\n"
  )
  expect((await restore({ sandboxId: "box-2", archivedId: "old-box" })).output).toBe(
    "Not this runner's sandbox\n"
  )
  expect(
    (await restore({ sandboxId: "box-1", archivedId: "old-box", workspaceId: "space-2" })).output
  ).toBe("Wrong workspace\n")
  expect(existsSync(join(folder, "note.txt"))).toBe(false)
  expect(
    await restore({ sandboxId: "box-1", archivedId: "old-box", workspaceId: "space-1" })
  ).toEqual({ code: 0, output: "" })
  expect(readFileSync(join(folder, "note.txt"), "utf8")).toBe("unfinished work")
  expect(git("status", "--porcelain")).toBe("?? note.txt")
})
