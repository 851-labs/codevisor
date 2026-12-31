import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const APPLE = { section: "__TEXT,__const", prefix: "_" }
const OTHER = { section: ".rodata", prefix: "" }

export function mascotArt(repo) {
  const path = join(repo, "packages/bot-mascot/resources/mascot.riv")
  const bytes = readFileSync(path)
  const tag = createHash("sha256").update(bytes).digest("base64url")
  const { section, prefix } =
    process.platform === "darwin"
      ? APPLE
      : process.platform === "win32"
        ? { section: ".rdata", prefix: "" }
        : OTHER
  return `#include <stdint.h>
#include <string.h>

__asm__(".section ${section}\\n.globl ${prefix}codevisor_mascot_file\\n${prefix}codevisor_mascot_file:\\n.incbin ${JSON.stringify(path.replaceAll("\\", "/")).replaceAll('"', '\\"')}\\n.byte 0\\n.text\\n");
extern const char codevisor_mascot_file[];

uint64_t codevisor_mascot_rive_length(void) { return ${bytes.length}; }
void codevisor_mascot_rive_copy(uint8_t *into, uint64_t room) { memcpy(into, codevisor_mascot_file, room < ${bytes.length} ? room : ${bytes.length}); }
uint64_t codevisor_mascot_rive_tag_length(void) { return ${tag.length}; }
void codevisor_mascot_rive_tag(uint8_t *into, uint64_t room) { memcpy(into, "${tag}", room < ${tag.length} ? room : ${tag.length}); }
`
}
