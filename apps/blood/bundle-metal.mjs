import { execFileSync } from "node:child_process"
import { join } from "node:path"

export function metalBytes(source, ci) {
  const required = ci && ci !== "false" && ci !== "0"
  if (!source && required)
    throw new Error(
      "Missing verified Metal typography for macOS CI. Check the locked Blood UI package."
    )
  return Buffer.from(source, "utf8")
}

export function compileMetal(directory, flags, bytes) {
  const object = join(directory, "metal.o")
  execFileSync("cc", [...flags, "-std=c11", "-O1", "-x", "c", "-c", "-", "-o", object], {
    input: translationUnit(bytes)
  })
  return object
}

function translationUnit(bytes) {
  return `#include <stdint.h>
#include <string.h>

static const uint8_t source[] = {
${initializer(bytes)}
0
};

uint64_t codevisor_metal_source(uint8_t *output, uint64_t capacity) {
    const uint64_t length = sizeof(source) - 1;
    if (output && capacity >= length) memcpy(output, source, length);
    return length;
}
`
}

function initializer(bytes) {
  const columns = 32
  const lines = []
  for (let offset = 0; offset < bytes.length; offset += columns) {
    lines.push(bytes.subarray(offset, offset + columns).join(",") + ",")
  }
  return lines.join("\n")
}
