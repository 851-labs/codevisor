import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  utimes,
  writeFile
} from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { ensurePostgresBinaries } from "./postgres-artifact.ts"

const version = "18.0.0-test"
const platform = `${process.platform}-${process.arch}`
const scratch: Array<string> = []
const servers: Array<{ close: () => void }> = []

afterEach(async () => {
  for (const server of servers.splice(0)) server.close()
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

const temporary = async (): Promise<string> => {
  const path = await mkdtemp(join(tmpdir(), "codevisor-postgres-artifact-"))
  scratch.push(path)
  return path
}

const packagedArchive = async (): Promise<Buffer> => {
  const root = await temporary()
  const native = join(root, "package", "native")
  await mkdir(join(native, "bin"), { recursive: true })
  await mkdir(join(native, "lib"), { recursive: true })
  await writeFile(join(native, "bin", "postgres"), "postgres")
  await writeFile(join(native, "bin", "initdb"), "initdb")
  for (const name of ["libicu.77.1.dylib", "libicu.77.dylib", "libicu.dylib"])
    await writeFile(join(native, "lib", name), "same library bytes")
  execFileSync("tar", ["-czf", join(root, "postgres.tgz"), "-C", root, "package"])
  return readFile(join(root, "postgres.tgz"))
}

const serve = async (archive: Buffer): Promise<{ url: string; requests: () => number }> => {
  let requests = 0
  const server = createServer((_request, response) => {
    requests += 1
    response.end(archive)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  return { url: `http://127.0.0.1:${port}/postgres.tgz`, requests: () => requests }
}

const repoWithLock = async (url: string, integrity: string): Promise<string> => {
  const repoRoot = await temporary()
  await mkdir(join(repoRoot, "scripts"))
  await writeFile(
    join(repoRoot, "scripts", "postgres.lock.json"),
    JSON.stringify({ version, assets: { [platform]: { url, integrity } } })
  )
  return repoRoot
}

const integrityOf = (archive: Buffer): string =>
  `sha512-${createHash("sha512").update(archive).digest("base64")}`

describe("postgres binaries", () => {
  it("installs the pinned archive once, sharing duplicate libraries", async () => {
    const archive = await packagedArchive()
    const origin = await serve(archive)
    const repoRoot = await repoWithLock(origin.url, integrityOf(archive))
    const environment = { CODEVISOR_POSTGRES_ARTIFACTS_ROOT: await temporary() }

    const first = await ensurePostgresBinaries(repoRoot, environment)
    const second = await ensurePostgresBinaries(repoRoot, environment)

    expect(second).toEqual(first)
    expect(origin.requests()).toBe(1)
    expect(await readFile(first.postgres, "utf8")).toBe("postgres")
    expect(await readlink(join(first.root, "lib", "libicu.dylib"))).toBe("libicu.77.1.dylib")
    expect((await lstat(join(first.root, "lib", "libicu.77.1.dylib"))).isFile()).toBe(true)
  })

  it("refuses an archive that doesn't match its pinned checksum", async () => {
    const archive = await packagedArchive()
    const origin = await serve(archive)
    const repoRoot = await repoWithLock(origin.url, integrityOf(Buffer.from("other")))
    const artifactsRoot = await temporary()

    await expect(
      ensurePostgresBinaries(repoRoot, { CODEVISOR_POSTGRES_ARTIFACTS_ROOT: artifactsRoot })
    ).rejects.toThrow(/checksum mismatch/)
    await expect(stat(join(artifactsRoot, `${version}-${platform}`))).rejects.toThrow()
  })

  it("prunes other versions unused for 30 days", async () => {
    const archive = await packagedArchive()
    const origin = await serve(archive)
    const repoRoot = await repoWithLock(origin.url, integrityOf(archive))
    const artifactsRoot = await temporary()
    const marker = (name: string) => join(artifactsRoot, name, ".codevisor-complete")
    for (const name of ["17.0.0-stale", "17.1.0-recent"]) {
      await mkdir(join(artifactsRoot, name), { recursive: true })
      await writeFile(marker(name), name)
    }
    const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
    await utimes(marker("17.0.0-stale"), fortyDaysAgo, fortyDaysAgo)

    await ensurePostgresBinaries(repoRoot, { CODEVISOR_POSTGRES_ARTIFACTS_ROOT: artifactsRoot })

    await expect(stat(join(artifactsRoot, "17.0.0-stale"))).rejects.toThrow()
    expect((await stat(join(artifactsRoot, "17.1.0-recent"))).isDirectory()).toBe(true)
  })
})
