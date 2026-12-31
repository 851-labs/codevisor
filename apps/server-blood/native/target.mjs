export const ARCH = process.env.CODEVISOR_BLOOD_ARCH ?? process.arch
export const MACHINE = { arm64: "aarch64", x64: "x86_64" }[ARCH]

if (MACHINE === undefined) throw new Error(`Unsupported processor: ${ARCH}`)
if (ARCH !== process.arch && process.platform !== "linux") {
  throw new Error("Only a Linux machine builds for the other processor")
}

export const IS_CROSS = ARCH !== process.arch
