import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const harness = `#import <Foundation/Foundation.h>
#include <string.h>

extern uint64_t codevisor_download_image_to_folder(NSURL *, const uint8_t *, uint64_t, const uint8_t *, uint64_t);
void *blood_mac_nswindow(uint64_t host) { return NULL; }

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 4) return 2;
        NSURL *folder = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]] isDirectory:YES];
        NSData *bytes = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:argv[2]]];
        if (!bytes) return 3;
        uint64_t result = codevisor_download_image_to_folder(folder, (const uint8_t *)argv[3],
            strlen(argv[3]), bytes.bytes, bytes.length);
        return result ? 0 : 1;
    }
}`

test(
  "native workspace downloads publish unchanged bytes privately without overwrites or redirects",
  {
    skip: process.platform !== "darwin"
  },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "blood-file-actions-")))
    t.after(() => rm(root, { recursive: true, force: true }))
    const app = join(root, "file-actions")
    const file = fileURLToPath(new URL("./file_actions.m", import.meta.url))
    execFileSync(
      "cc",
      ["-fobjc-arc", "-framework", "AppKit", file, "-x", "objective-c", "-", "-o", app],
      { input: harness }
    )
    const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
    const bytes = await sharp({
      create: { width: 21, height: 20, channels: 4, background: "#658d4a" }
    })
      .png()
      .toBuffer()
    const source = join(root, "image.png")
    const directory = join(root, "Local")
    await writeFile(source, bytes)
    await mkdir(directory, { mode: 0o700 })
    const save = (name, folder = directory) => execFileSync(app, [folder, source, name])
    const denied = (name, folder) =>
      assert.throws(
        () => save(name, folder),
        (error) => error.status === 1
      )
    const name = "Lake #2.png"
    await writeFile(join(directory, name), "existing")
    await symlink(source, join(directory, "Lake #2 2.png"))
    save(name)
    assert.equal(await readFile(join(directory, name), "utf8"), "existing")
    const target = join(directory, "Lake #2 3.png")
    assert.deepEqual(await readFile(target), bytes)
    assert.equal((await stat(target)).mode & 0o777, 0o600)
    const long = "a".repeat(247) + "🌊.png"
    save(long)
    save(long)
    assert.deepEqual(await readFile(join(directory, "a".repeat(247) + " 2.png")), bytes)
    const expected = await readdir(directory)
    for (const bad of [
      "../image.png",
      ".hidden.png",
      "hidden.\u202Epng",
      "x.txt",
      "x.webp",
      "other/y.png",
      "file\r.png"
    ])
      denied(bad)
    const link = join(root, "alias")
    await symlink(directory, link)
    denied("redirect.png", link)
    await chmod(directory, 0o777)
    denied("shared.png")
    assert.deepEqual(await readFile(source), bytes)
    assert.deepEqual(await readdir(directory), expected)
  }
)

test(
  "Finder downloads copy selections to private files without changing existing entries",
  {
    skip: process.platform !== "darwin"
  },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "blood-tree-actions-")))
    t.after(() => rm(root, { recursive: true, force: true }))
    const target = join(root, "tree-tests")
    const source = fileURLToPath(new URL("./mac/TreeDownloadTests.m", import.meta.url))
    execFileSync("cc", ["-fobjc-arc", "-fblocks", "-framework", "Foundation", source, "-o", target])
    execFileSync(target, [], { env: { ...process.env, TMPDIR: root } })
    assert.deepEqual(await readdir(root), ["tree-tests"])
  }
)
