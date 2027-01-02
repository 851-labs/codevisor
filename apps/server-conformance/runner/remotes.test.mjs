import assert from "node:assert/strict"
import * as fs from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, relative } from "node:path"
import { describe, it } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

import { foodWorktreeNames, productionFoodWorktreeNames } from "@codevisor/worktrees"

import { nodeCheckouts } from "./node-checkouts.mjs"
import { clone, commitAll, git, gitIn, inside, repository } from "./repositories.mjs"
import { all, file, folder, link, mode, nothing, startComparing } from "./same.mjs"

process.env.HOME = fs.realpathSync(tmpdir())
const { same, started } = startComparing("checkouts", nodeCheckouts)
const together = { concurrency: true }

const caught = (work) =>
  work.then(
    (value) => value ?? "done",
    ({ name, message, operation, code }) => ({ name, message, operation, code })
  )

const removeForGood = async (path) => {
  do {
    fs.rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    await sleep(200)
  } while (fs.existsSync(path))
}

const withSsh = (script) => ({
  ...process.env,
  GIT_ALLOW_PROTOCOL: "ssh",
  GIT_SSH_COMMAND: `sh -c '${script}' fake`
})
const slowRemote = () =>
  process.platform === "win32"
    ? {
        ...withSsh('exec "$TEST_NODE" -e "setTimeout(()=>{},30000)" --'),
        TEST_NODE: process.execPath,
        GIT_SSH_VARIANT: "ssh"
      }
    : withSsh("sleep 30")
const complaining = (text) => withSsh(`echo "${text}" >&2; exit 1`)
const remote = "ssh://nobody@example.invalid/a/b.git"

const complaints = [
  "ERROR: Repository not found.",
  "Permission denied (publickey).",
  "ssh: Could not resolve hostname x: Could not resolve host",
  "fatal: write error: No space left on device",
  "fatal: x does not appear to be a git repository",
  "something else entirely"
]

describe("remotes", together, () => {
  it("are probed alike", async () => {
    await same(repository("source"), async (checkouts, root) => [
      await checkouts.probeRemote(join(root, "source"), process.env),
      await checkouts.probeRemote(join(root, "missing"), process.env),
      await checkouts.probeRemote(join(root, "source")),
      await checkouts.probeRemote(join(root, "source"), { PATH: "/nowhere" })
    ])
  })

  it("fail to be probed alike", async () => {
    for (const complaint of complaints) {
      const { value } = await same(nothing, (checkouts) =>
        checkouts.probeRemote(remote, complaining(complaint))
      )
      assert.equal(value.ok, false)
    }
  })

  it("time out alike", async () => {
    const slow = slowRemote()
    const { value } = await same(nothing, (checkouts) =>
      checkouts.probeRemote(remote, slow, undefined, 300)
    )
    assert.equal(value.code, "network")
  })

  it("stop being probed alike", async () => {
    const { value } = await same(nothing, (checkouts) =>
      checkouts.probeRemote(remote, slowRemote(), AbortSignal.timeout(300))
    )
    assert.equal(value.code, "cancelled")
  })
})

const homes = (root) => relative(homedir(), join(root, "mirror"))

const wanted = (root, changes = {}) => ({
  name: "work",
  repoUrl: join(root, "source"),
  baseFolder: root,
  env: process.env,
  ...changes
})

describe("clones", together, () => {
  it("are made alike", async () => {
    await same(repository("source"), async (checkouts, root) => {
      const lines = []
      const listen = (stream, line) => lines.push([stream, line])
      await checkouts.cloneRepository(join(root, "source"), join(root, "copy"), listen, process.env)
      return lines
    })
  })

  it("open a published branch alike when the default one doesn't exist", async () => {
    const published = all(
      repository("source"),
      git("init", "-q", "--bare", "--initial-branch", "trunk", "empty"),
      inside("source", git("push", "-q", "../empty", "HEAD:main"))
    )
    const { value } = await same(published, async (checkouts, root) => {
      const copy = join(root, "copy")
      await checkouts.cloneRepository(join(root, "empty"), copy, undefined, process.env)
      return [await checkouts.gitCurrentBranch(copy, process.env), fs.readdirSync(copy).toSorted()]
    })
    assert.deepEqual(value, ["main", [".git", "kept.txt"]])
  })

  it("fail alike", async () => {
    await same(nothing, (checkouts, root) =>
      caught(checkouts.cloneRepository(join(root, "none"), join(root, "copy")))
    )
    await same(nothing, (checkouts, root) =>
      caught(checkouts.cloneRepository(remote, join(root, "copy"), undefined, { PATH: "/nowhere" }))
    )
    for (const complaint of complaints) {
      await same(nothing, (checkouts, root) =>
        caught(
          checkouts.cloneRepository(
            remote,
            join(root, "copy"),
            undefined,
            complaining(`Receiving objects: 10%\n${complaint}`)
          )
        )
      )
    }
  })

  it("stop alike", async () => {
    const { value } = await same(nothing, async (checkouts, root) => {
      const signal = AbortSignal.timeout(300)
      const slow = slowRemote()
      const copy = join(root, "copy")
      const failure = await caught(checkouts.cloneRepository(remote, copy, undefined, slow, signal))
      await removeForGood(copy)
      return failure
    })
    assert.equal(value.code, "cancelled")
  })

  it("choose where to go alike", async () => {
    const source = repository("source")
    const taken = all(source, folder("work"), folder("work-2"))
    const cloned = all(source, folder("work"), clone("source", "work-2"))
    for (const prepare of [source, taken, cloned, all(cloned, folder("mirror"))]) {
      for (const home of [undefined, "../up", homes]) {
        await same(prepare, (checkouts, root) => {
          const homeRelativePath = typeof home === "function" ? home(root) : home
          return checkouts.chooseCloneDestination(wanted(root, { homeRelativePath }))
        })
      }
    }
  })

  it("recognize the same repository alike", async () => {
    const origins = [
      "git@github.com:Some/Repo.git",
      "https://user:secret@github.com:443/some/repo/",
      "ssh://git@github.com/some/repo.git",
      "https://github.com/some/x/../re%70o.git?a#b",
      "github.com:~/some/repo",
      "https://github.com/other/repo",
      "github.com//some/repo",
      "https://bad host/some/repo",
      "/plain/path"
    ]
    for (const repoUrl of ["https://github.com/some/repo", "git@github.com:~/some/repo.git"]) {
      for (const origin of origins) {
        const work = all(repository("work"), inside("work", git("remote", "add", "origin", origin)))
        await same(work, (checkouts, root) =>
          checkouts.chooseCloneDestination({
            name: "work",
            repoUrl,
            baseFolder: root,
            env: process.env
          })
        )
      }
    }
  })
})

const bare = git("init", "-q", "--bare", "remote")
const named = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "t@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "t@example.test"
}
const settings = (...pairs) => ({
  GIT_CONFIG_COUNT: String(pairs.length),
  ...Object.fromEntries(
    pairs.flatMap(([key, value], at) => [
      [`GIT_CONFIG_KEY_${at}`, key],
      [`GIT_CONFIG_VALUE_${at}`, value]
    ])
  )
})
const onMain = ["init.defaultBranch", "main"]

const publish =
  (env, options = {}) =>
  (checkouts, root) =>
    caught(
      checkouts.publishToRemote(join(root, "work"), join(root, "remote"), {
        initialize: true,
        env: { ...process.env, ...settings(onMain), ...env },
        ...options
      })
    )

describe("publishing", together, () => {
  const project = all(folder("work"), file("work/a"), file("work/.env"), file("work/.env.local"))

  it("pushes alike", async () => {
    const begun = all(project, inside("work", git("init", "-q")))
    for (const prepare of [project, begun, repository("work")]) {
      await same(all(bare, prepare), publish(named))
    }
    await same(all(bare, repository("work")), publish(named, { initialize: false }))
  })

  it("fails alike", async () => {
    const strict = settings(onMain, ["user.useConfigOnly", "true"])
    const busy = all(bare, repository("other"), (root) =>
      gitIn(join(root, "other"), "push", "-q", "../remote", "HEAD:main")
    )
    const diverged = inside("work", all(file("mine"), commitAll("mine")))
    const { value: unnamed } = await same(all(bare, project), publish(strict))
    assert.equal(unnamed.code, "identity_missing")
    const { value: rejected } = await same(
      all(
        bare,
        busy,
        repository("work"),
        diverged,
        inside("work", git("commit", "-q", "--amend", "-m", "x"))
      ),
      publish(named)
    )
    assert.equal(rejected, "done")
    const { value: refused } = await same(
      all(bare, busy, folder("work"), file("work/mine")),
      publish(named)
    )
    assert.equal(refused.code, "push_rejected")
    await same(project, publish(named))
    await same(all(bare, folder("work")), publish(named, { initialize: false }))
  })
})

const envFiles = all(
  repository("work"),
  folder("work/sub/deep"),
  folder("work/.env.d"),
  file("work/.gitignore", ".env\nsecret\n"),
  file("work/.env", "A=1\n"),
  file("work/.env.Local"),
  file("work/.env.local"),
  file("work/.env."),
  file("work/.envoy"),
  file("work/.envrc"),
  file("work/sub/.dev.vars"),
  file("work/sub/deep/.dev.vars.x", Buffer.from([255, 65])),
  file("work/.env.big", "x".repeat(1024 * 1024 + 1)),
  file("work/.env.d/inner"),
  link("work/.env", "work/.env.link")
)

describe("env files", together, () => {
  it("are listed alike", async () => {
    const plain = all(folder("work"), file("work/.env"))
    const nested = all(repository("."), folder("work"), file("work/.env"))
    for (const prepare of [envFiles, plain, nested, repository("work")]) {
      await same(prepare, (checkouts, root) =>
        checkouts.folderSetupSource(join(root, "work"), process.env)
      )
    }
    await same(nothing, (checkouts) => checkouts.folderSetupSource("/usr/share", process.env))
  })

  it("are read alike", async () => {
    const choices = [[], [".env", "sub/deep/.dev.vars.x"], [".env", "kept.txt"], ["../x"]]
    for (const paths of choices) {
      await same(envFiles, (checkouts, root) => checkouts.readEnvFiles(join(root, "work"), paths))
    }
  })

  it("are written alike", async () => {
    const prepare = all(folder("work"), folder("out"), link("out", "work/way"), file("work/kept"))
    const paths = [".env", "a/b/.env", "kept", "../x", "/x", "a//b", "way/x", "C:x", "a/./b", ""]
    for (const path of paths) {
      await same(prepare, (checkouts, root) =>
        checkouts.writeEnvFiles(join(root, "work"), [{ path, contents: "secret é" }])
      )
    }
    await same(nothing, (checkouts, root) => checkouts.writeEnvFiles(join(root, "none"), []))
  })
})

const claim = (root, naming, takenNames) => ({
  root: join(root, "claims"),
  alsoTakenIn: [join(root, "others"), join(root, "missing")],
  ...(takenNames === undefined ? {} : { takenNames }),
  naming
})

describe("folder claims", together, () => {
  it("follow a name alike", async () => {
    const taken = all(folder("claims/fig"), folder("others/fig-2"))
    const long = `${"l".repeat(61)}-ong`
    await same(taken, async (checkouts, root) => [
      await checkouts.claimNamedFolder(claim(root, { base: "fig" }, ["fig-3"])),
      await checkouts.claimNamedFolder(claim(root, { base: "fig" })),
      await checkouts.claimNamedFolder(claim(root, { base: long })),
      await checkouts.claimNamedFolder(claim(root, { base: long })),
      (await checkouts.claimNamedFolder(claim(root, { base: "bad/name" }))) ?? "nothing"
    ])
  })

  it("pick food names alike", async () => {
    const known = new Set(productionFoodWorktreeNames)
    const { runner, base } = started
    const root = join(base, "food")

    const alone = await runner.checkouts.claimNamedFolder(claim(root, { style: "production" }))
    assert.ok(known.has(alone))
    const left = productionFoodWorktreeNames.find((name) => name !== alone)
    const last = await runner.checkouts.claimNamedFolder(
      claim(
        root,
        { style: "production" },
        productionFoodWorktreeNames.filter((name) => name !== left)
      )
    )
    assert.equal(last, left)
    const extra = await runner.checkouts.claimNamedFolder(
      claim(root, { style: "production" }, productionFoodWorktreeNames)
    )
    assert.match(extra, /-[0-9a-f]{8}$/)
    assert.ok(known.has(extra.slice(0, -9)))
    const numbered = await runner.checkouts.claimNamedFolder(claim(root, { style: "development" }))
    assert.match(numbered, /-\d{4}$/)
    assert.ok(foodWorktreeNames.includes(numbered.slice(0, -5)))
    assert.deepEqual(
      new Set(fs.readdirSync(join(root, "claims"))),
      new Set([alone, last, extra, numbered])
    )
  })
})

const fakeGh = (output, status = 0, stream = 1) =>
  all(
    folder("bin"),
    file("bin/answer", output),
    file(
      "bin/gh",
      `#!/bin/sh\necho "$@ $GH_PROMPT_DISABLED $NO_COLOR" > "$ASKED"\n/bin/cat "$0-answer" 2>/dev/null\n/bin/cat "\${0%/gh}/answer" >&${stream}\nexit ${status}\n`
    ),
    mode("bin/gh", 0o755)
  )

const find = (branch, owned) => (checkouts, root) => {
  const env = { PATH: join(root, "bin"), ASKED: join(root, "asked") }
  return checkouts
    .findPullRequest(root, env, branch, owned)
    .then((found) => (found === undefined ? "unknown" : found))
}

describe("pull requests", together, () => {
  const open = {
    number: 12,
    title: "Fix “it”",
    state: "OPEN",
    isDraft: false,
    url: "https://example.test/12",
    statusCheckRollup: [],
    createdAt: "2026-02-03T04:05:06Z"
  }
  const answers = [
    open,
    { ...open, state: "MERGED", isDraft: true },
    { ...open, state: "CLOSED", statusCheckRollup: null },
    { ...open, state: "ODD" },
    { ...open, number: "12" },
    { ...open, title: null },
    { ...open, statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
    { ...open, statusCheckRollup: [{ status: "IN_PROGRESS", conclusion: "" }] },
    { ...open, statusCheckRollup: [{ status: "QUEUED" }, { state: "FAILURE" }] },
    { ...open, statusCheckRollup: [{ state: "EXPECTED" }] },
    { ...open, statusCheckRollup: [{ state: "SUCCESS" }] },
    [],
    null
  ]

  it("are described alike", async () => {
    for (const answer of answers) {
      await same(fakeGh(JSON.stringify(answer)), find("mine"))
    }
    await same(fakeGh("not json"), find("mine"))
  })

  it("are ignored when they're older than the branch", async () => {
    const times = ["2026-02-03T04:05:05.999Z", "2026-02-03T04:05:06.001Z", "never"]
    for (const ownedSince of times) {
      for (const name of ["mine", "other"]) {
        await same(fakeGh(JSON.stringify(open)), find("mine", { name, ownedSince }))
      }
    }
  })

  it("are missing alike", async () => {
    await same(nothing, find("mine"))
    await same(fakeGh('no pull requests found for branch "mine"', 1, 2), find("mine"))
    await same(fakeGh("no open pull request found", 1, 2), find("mine"))
    await same(fakeGh("not signed in", 4, 2), find("mine"))
  })
})
