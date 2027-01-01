import { copyFileSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

function machine(file) {
  const image = readFileSync(file)
  const pe = image.readUInt32LE(60)
  if (image.readUInt32LE(pe) !== 0x4550) throw new Error(`Invalid PE header in ${file}`)
  return image.readUInt16LE(pe + 4)
}

export function stageRuntime(bin, redist) {
  const target = machine(join(bin, "Codevisor.exe"))
  const arch = { 0x8664: "x64", 0xaa64: "arm64" }[target]
  if (!arch || machine(join(bin, "screen_channel.dll")) !== target) throw new Error("Windows client and screen channel architectures must match")
  if (!redist) throw new Error("Package from a Visual Studio developer shell with VCToolsRedistDir set")
  const folder = join(redist, arch)
  const crt = readdirSync(folder).find((name) => /^Microsoft\.VC\d+\.CRT$/i.test(name))
  if (!crt) throw new Error(`Missing ${arch} Visual C++ redistributable`)
  const dll = "vcruntime140.dll"
  const source = join(folder, crt, dll)
  if (machine(source) !== target) throw new Error(`Expected the ${arch} Visual C++ runtime`)
  copyFileSync(source, join(bin, dll))
}
