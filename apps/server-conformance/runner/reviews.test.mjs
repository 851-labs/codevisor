import assert from "node:assert/strict"
import * as fs from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"

import { nodeCheckouts } from "./node-checkouts.mjs"
import { clone, commitAll, git, gitIn, inside, repository } from "./repositories.mjs"
import { all, file, folder, hardLink, mode, nothing, startComparing, timed } from "./same.mjs"

const { same } = startComparing("checkouts", nodeCheckouts)
const together = { concurrency: true }
const work = (root) => join(root, "work")

const caught = (promise) =>
  promise.then(
    (value) => value ?? "nothing",
    ({ name, message, code, operation }) => ({ name, message, code, operation })
  )

const remove = (name) => (root) => fs.rmSync(join(root, name))
const move = (from, to) => (root) => fs.renameSync(join(root, from), join(root, to))
const lines = (count) => Array.from({ length: count }, (_, at) => `line ${at}\n`).join("")

const windows = process.platform === "win32"
const capital = windows ? "BB" : "B"
const unusual = windows ? "a&b" : "a\tb"
const quoted = windows ? "q'q" : 'q"q'
const names = ["b", capital, "é", "z z", "\u{1f600}", "\uffee", unusual, quoted, "sub/x"]
const committed = all(
  folder("work/sub"),
  file("work/.gitignore", "ignored\n"),
  file("work/moved", lines(40)),
  file("work/gone"),
  file("work/kept", lines(3)),
  file("work/binary", Buffer.from([0, 1, 2])),
  file("work/latin", Buffer.from([0xe9, 10])),
  file("work/mode"),
  inside("work", all(git("init", "-q", "-b", "main"), commitAll("first")))
)
const changed = inside(
  "work",
  all(
    ...names.map((name) => file(name, `${name}\n`)),
    file("ignored"),
    file("empty", ""),
    file("no-newline", "one\ntwo"),
    file("bom", "\ufeffmarked"),
    move("moved", "renamed"),
    remove("gone"),
    file("kept", lines(5)),
    file("binary", Buffer.from([0, 1, 3])),
    file("latin", Buffer.from([0xe8, 10])),
    mode("mode", 0o755),
    windows ? hardLink("kept", "linked") : (root) => fs.symlinkSync("kept", join(root, "linked")),
    git("add", "kept", "empty"),
    file("kept", lines(6))
  )
)

const modes = ["uncommitted", "unstaged", "staged", "branch", "lastTurn"]
const reviewAll = async (checkouts, root, options) => {
  const reviews = []
  for (const name of modes) reviews.push(await caught(checkouts.gitDiff(work(root), name, options)))
  return reviews
}

describe("reviews", together, () => {
  it("compare alike", async () => {
    const { value } = await same(all(committed, changed), async (checkouts, root) => {
      const env = await checkouts.gitEnvironment()
      return [await reviewAll(checkouts, root), await reviewAll(checkouts, root, { env })]
    })
    assert.ok(value[0][0].files.length > 10)
  })

  it("compare against a base alike", async () => {
    const branched = all(
      committed,
      clone("work", "copy"),
      inside("copy", all(git("checkout", "-q", "-b", "mine"), file("mine"), commitAll("mine")))
    )
    for (const base of [undefined, "", "main", "origin/main", "nowhere", "-x"]) {
      await same(branched, (checkouts, root) =>
        caught(checkouts.gitDiff(join(root, "copy"), "branch", base === undefined ? {} : { base }))
      )
    }
  })

  it("skip what's known alike", async () => {
    const { value } = await same(all(committed, changed), async (checkouts, root) => {
      const { revision } = await checkouts.gitDiff(work(root), "uncommitted")
      return checkouts.gitDiff(work(root), "uncommitted", { knownRevision: revision })
    })
    assert.equal(value.unchanged, true)
  })

  it("cope alike with repositories in odd states", async () => {
    const unborn = all(folder("work"), inside("work", all(git("init", "-q"), file("a"))))
    const nested = all(committed, inside("work", repository("inner")))
    const conflicted = all(committed, (root) => {
      const tree = work(root)
      all(git("checkout", "-q", "-b", "other"), file("kept", "theirs\n"), commitAll("theirs"))(tree)
      all(git("checkout", "-q", "main"), file("kept", "ours\n"), commitAll("ours"))(tree)
      assert.throws(() => gitIn(tree, "merge", "other"))
    })
    for (const prepare of [unborn, nested, conflicted, folder("work"), nothing]) {
      await same(prepare, (checkouts, root) => reviewAll(checkouts, root))
    }
  })

  it("leave out what's too big alike", async () => {
    const big = "x".repeat(1024 * 1024)
    const large = all(
      committed,
      file("work/just-fits", big),
      file("work/too-big", `${big}x`),
      ...Array.from({ length: 14 }, (_, at) => file(`work/part-${at}`, `${at}${big.slice(9)}`))
    )
    await same(large, (checkouts, root) => checkouts.gitDiff(work(root), "uncommitted"))
    const many = Array.from({ length: 310 }, (_, at) => file(`work/many-${at}`))
    const { value } = await same(all(committed, ...many), async (checkouts, root) => {
      const { files, truncated, totalFiles } = await checkouts.gitDiff(work(root), "uncommitted")
      return { paths: files.map(({ path }) => path), truncated, totalFiles }
    })
    assert.equal(value.paths.length, 300)
    assert.equal(value.truncated, true)
    assert.ok(value.totalFiles >= 310)
  })
})

describe("turn starts", together, () => {
  it("are recorded alike", async () => {
    const unborn = all(folder("work"), inside("work", all(git("init", "-q"), file("a"))))
    for (const prepare of [all(committed, changed), unborn, folder("work")]) {
      await same(prepare, async (checkouts, root) => {
        const options = {
          env: await checkouts.gitEnvironment(),
          signal: new AbortController().signal
        }
        const recorded = await checkouts.recordTurnStartSnapshot(work(root), options)
        file("work/later")(root)
        return [recorded, await caught(checkouts.gitDiff(work(root), "lastTurn"))]
      })
    }
  })
})

const totals = (checkouts, root) => caught(checkouts.gitBranchDiffTotals(work(root)))

describe("branches", together, () => {
  it("are listed alike", async () => {
    const copied = all(
      committed,
      inside("work", git("branch", "some/other")),
      clone("work", "copy")
    )
    const detached = all(copied, inside("copy", git("checkout", "-q", "--detach")))
    for (const prepare of [copied, detached]) {
      await same(prepare, async (checkouts, root) => [
        await checkouts.gitRefs(work(root)),
        await checkouts.gitRefs(join(root, "copy"), await checkouts.gitEnvironment())
      ])
    }
    await same(folder("work"), (checkouts, root) => caught(checkouts.gitRefs(work(root))))
  })

  it("are totalled alike", async () => {
    const unborn = all(folder("work"), inside("work", all(git("init", "-q"), file("a"))))
    for (const prepare of [all(committed, changed), committed, unborn, folder("work")]) {
      await same(prepare, totals)
    }
  })
})

const changes = (checkouts, root) => caught(checkouts.checkoutChanges(work(root)))

describe("working changes", together, () => {
  const plain = ["b", capital, "é", "z z", "sub/x", "empty", "no-newline", "bom", "renamed", "kept"]
  const others = ["binary", "latin", "mode", "\u{1f600}", "\uffee", quoted]
  const dated = all(
    changed,
    inside("work", all(remove(unusual), ...plain.map(timed), ...others.map(timed)))
  )

  it("are listed alike", async () => {
    const unborn = all(folder("work"), inside("work", all(git("init", "-q"), file("a"))))
    const { value } = await same(all(committed, dated), changes)
    assert.equal(value.modifiedAt.kept, "2023-11-14T22:13:20.456Z")
    for (const prepare of [committed, unborn, folder("work"), nothing]) await same(prepare, changes)
    await same(all(committed, dated), (checkouts, root) =>
      checkouts.checkoutChanges(join(work(root), "sub"))
    )
  })

  it("are cut short alike", async () => {
    const many = Array.from({ length: 305 }, (_, at) => `work/many-${at}`)
    const { value } = await same(
      all(committed, ...many.map((name) => file(name)), ...many.map(timed)),
      (checkouts, root) => checkouts.checkoutChanges(work(root))
    )
    assert.equal(value.changes.truncated, true)
    assert.equal(value.changes.files.length, 300)
  })
})
