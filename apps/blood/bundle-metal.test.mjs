import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { compileMetal, metalBytes } from "./bundle-metal.mjs"

test("unverified macOS typography falls back locally and fails closed in CI", () => {
  for (const ci of [undefined, "", "false", "0"]) assert.equal(metalBytes("", ci).length, 0)
  for (const ci of ["true", "1"]) assert.throws(() => metalBytes("", ci), /verified Metal/)
})

const native = { skip: process.platform === "win32" }

test("the C reader reports UTF-8 length and only copies complete payloads", native, (t) => {
  const source = '#include "fixture"\n\\\0🌱'.repeat(3000)
  const expected = Buffer.from(source)
  const read = reader(t, metalBytes(source, "true"))

  assert.deepEqual(read(expected.length), Buffer.concat([expected, expected]))
})

test("the fallback object exports the same reader without writing a byte", native, (t) => {
  const read = reader(t, metalBytes("", undefined))
  assert.deepEqual(read(0), Buffer.alloc(0))
})

function reader(t, bytes) {
  const dir = mkdtempSync(join(tmpdir(), "blood-metal-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const object = compileMetal(dir, [], bytes)
  const binary = join(dir, "reader")
  execFileSync("cc", [object, "-std=c11", "-x", "c", "-", "-o", binary], { input: probe })
  return (length) => execFileSync(binary, [String(length)])
}

const probe = `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

uint64_t codevisor_metal_source(uint8_t *output, uint64_t capacity);

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    size_t length = strtoull(argv[1], NULL, 10);
    if (codevisor_metal_source(NULL, 0) != length) return 2;
    if (codevisor_metal_source(NULL, UINT64_MAX) != length) return 3;

    uint8_t *output = malloc(length + 1);
    if (!output) return 4;
    memset(output, 0xff, length + 1);
    if (length && codevisor_metal_source(output, length - 1) != length) return 5;
    for (size_t i = 0; i <= length; ++i) if (output[i] != 0xff) return 6;

    if (codevisor_metal_source(output, length) != length) return 7;
    if (fwrite(output, 1, length, stdout) != length) return 8;
    if (output[length] != 0xff) return 9;
    memset(output, 0xff, length + 1);
    if (codevisor_metal_source(output, length + 1) != length) return 10;
    if (output[length] != 0xff) return 11;
    if (fwrite(output, 1, length, stdout) != length) return 12;
    free(output);
    return 0;
}
`
