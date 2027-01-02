import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import { missingRust } from "./rust.ts"

async function checkout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "codevisor-rust-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, "rust-toolchain.toml"), '[toolchain]\nchannel = "1.98.1"\n')
  return root
}

const having = (version?: string) => ({ installed: async () => version })

test("without Rust one sentence has the pinned version and the command", async () => {
  const said = await missingRust(await checkout(), { platform: "linux", ...having() })
  assert.equal(
    said,
    `This build needs Rust 1.98.1 and finds none. Install it with: curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.98.1 && . "$HOME/.cargo/env"`
  )
})

test("a Mac has the command of Linux, and Windows its own", async () => {
  const root = await checkout()
  const mac = await missingRust(root, { platform: "darwin", ...having() })
  const windows = await missingRust(root, { platform: "win32", ...having() })
  assert.equal(mac, await missingRust(root, { platform: "linux", ...having() }))
  assert.match(windows ?? "", /winget install -e --id Rustlang\.Rustup .*1\.98\.1/)
})

test("an older Rust of the system isn't enough, the pinned or a newer one is", async () => {
  const root = await checkout()
  assert.match(
    (await missingRust(root, having("1.75.0"))) ?? "",
    /needs Rust 1\.98\.1 and finds only 1\.75\.0/
  )
  assert.equal(await missingRust(root, having("1.98.1")), undefined)
  assert.equal(await missingRust(root, having("1.100.0")), undefined)
})
