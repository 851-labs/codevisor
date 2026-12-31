import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { afterAll, describe, expect, it, vi } from "vitest"

const native = resolve(import.meta.dirname, "../../server-blood/native")
const program =
  process.env.CODEVISOR_BLOOD_SERVER ??
  resolve(import.meta.dirname, "../../../tmp/blood-server/bin/codevisor-server-dev")

const ATTEMPTS = `
#define _GNU_SOURCE
#include "confinement.h"
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <sys/mman.h>
#include <sys/ptrace.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

static void tell(const char *name, long result) {
  printf("%s %s\\n", name, result >= 0 ? "allowed" : errno == EPERM ? "refused" : "failed");
}

int main(void) {
  static char page[4096] __attribute__((aligned(4096)));
  if (!confine_process()) return 1;
  tell("open", syscall(SYS_openat, AT_FDCWD, "/etc/passwd", O_RDONLY));
  tell("socket", socket(AF_INET, SOCK_STREAM, 0));
  tell("fork", syscall(SYS_clone, SIGCHLD, 0, 0, 0, 0));
  tell("exec", execl("/bin/true", "true", NULL));
  tell("kill", kill(getppid(), 0));
  tell("trace", ptrace(PTRACE_ATTACH, getppid(), 0, 0));
  tell("unlink", syscall(SYS_unlinkat, AT_FDCWD, "nothing", 0));
  tell("map-code", (long)mmap(NULL, 4096, PROT_READ | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0));
  tell("protect-code", mprotect(page, sizeof page, PROT_READ | PROT_WRITE | PROT_EXEC));
  tell("map-memory", (long)mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0));
  return 0;
}
`

const statusOf = (pid: number | undefined): string => readFileSync(`/proc/${pid}/status`, "utf8")

describe.runIf(process.platform === "linux")("the system call filter around agents' code", () => {
  const folder = mkdtempSync(join(tmpdir(), "confinement-"))
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it("refuses files, sockets, programs, signals and new code, but not memory", () => {
    const source = join(folder, "attempts.c")
    const attempts = join(folder, "attempts")
    writeFileSync(source, ATTEMPTS)
    execFileSync("cc", [`-I${native}`, source, join(native, "confinement_linux.c"), "-o", attempts])

    const said = execFileSync(attempts, { encoding: "utf8" }).trim().split("\n")

    expect(said).toEqual([
      "open refused",
      "socket refused",
      "fork refused",
      "exec refused",
      "kill refused",
      "trace refused",
      "unlink refused",
      "map-code refused",
      "protect-code refused",
      "map-memory allowed"
    ])
  })

  it("is in place in the process that runs the code", async () => {
    const child = spawn(program, ["run-code"], { env: {}, stdio: ["pipe", "ignore", "inherit"] })
    try {
      await vi.waitFor(() => expect(statusOf(child.pid)).toMatch(/^Seccomp:\s+2$/m), {
        timeout: 10_000
      })
      expect(statusOf(child.pid)).toMatch(/^NoNewPrivs:\s+1$/m)
    } finally {
      child.kill("SIGKILL")
      await once(child, "exit")
    }
  })
})

describe.runIf(process.platform === "win32")("the Windows code sandbox", () => {
  const worker = join(dirname(program), "codevisor-sandbox.exe")
  const input =
    JSON.stringify({
      method: "run",
      params: { kind: "execute", code: "async () => 6 * 7", budgetMs: 2000 }
    }) + "\n"
  const env = { SystemRoot: process.env["SystemRoot"] }
  it("refuses to read a script outside the container", () => {
    const result = spawnSync(worker, [], { env, input, encoding: "utf8", timeout: 10000 })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("couldn't be locked down")
    expect(result.stdout).toBe("")
  })
  it("refuses to start without the Windows application data directory", () => {
    const result = spawnSync(program, ["run-code"], {
      env,
      input,
      encoding: "utf8",
      timeout: 10000
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe("")
  })
})
