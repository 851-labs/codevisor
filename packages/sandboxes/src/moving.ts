import { serverUserLines, shellQuote } from "./bootstrap.js"
import type { ExecRequest, MachinePlatform } from "./provider.js"

export interface MovableMachine {
  readonly providerMachineId?: string | undefined
  readonly platform?: MachinePlatform | undefined
}

export interface SandboxMoving {
  readonly isNeeded: (machine: MovableMachine) => boolean
  readonly check: (providerMachineId: string) => Promise<void>
  readonly archive: (providerMachineId: string) => Promise<boolean>
  readonly copy: (providerMachineId: string, options: { readonly anew: boolean }) => Promise<string>
}

export type CopyComparison = "same" | "different" | "outdated" | "foreign"

const comparisons: ReadonlySet<string> = new Set<CopyComparison>([
  "same",
  "different",
  "outdated",
  "foreign"
])

const listTimeoutMs = 15 * 60 * 1000
const folder = "/var/lib/codevisor-move"

const listFiles = [
  "umask 077",
  "export LC_ALL=C",
  ...serverUserLines,
  `if [ -z "$home" ]; then echo "This sandbox has no Codevisor user" >&2; exit 1; fi`,
  'cd "$home"',
  "list_files() {",
  "  find . -xdev -type d -printf 'd %m %u:%g %p\\0' | sort -z",
  "  find . -xdev \\( -type f -o -type l \\) -printf '%y %m %u:%g %s %p -> %l\\0' | sort -z",
  "  find . -xdev -type f -print0 | sort -z | xargs -0 -r sha256sum -z --",
  "}",
  "list_into() {",
  `  list_files > "$1" 2> ${folder}/problems || true`,
  `  if [ -s ${folder}/problems ]; then head -n 5 ${folder}/problems >&2; exit 1; fi`,
  "}",
  "hash() { sha256sum | cut -d' ' -f1; }"
]

export const listFilesRequest = (): ExecRequest => ({
  timeoutMs: listTimeoutMs,
  script: [
    "set -eu",
    ...listFiles,
    `mkdir -p ${folder}`,
    `list_into ${folder}/files`,
    "sync",
    `hash < ${folder}/files`,
    ""
  ].join("\n")
})

export const compareFilesRequest = (list: string): ExecRequest => ({
  timeoutMs: listTimeoutMs,
  script: [
    "set -eu",
    ...listFiles,
    `if ! [ -f ${folder}/files ]; then echo foreign; exit 0; fi`,
    `if [ "$(hash < ${folder}/files)" != ${shellQuote(list)} ]; then echo outdated; exit 0; fi`,
    `list_into ${folder}/found`,
    `if cmp -s ${folder}/files ${folder}/found; then echo same; exit 0; fi`,
    "echo different",
    `tr '\\0' '\\n' < ${folder}/files | sort > ${folder}/before`,
    `tr '\\0' '\\n' < ${folder}/found | sort > ${folder}/after`,
    `comm -3 ${folder}/before ${folder}/after | head -n 20`,
    ""
  ].join("\n")
})

export const forgetFilesRequest = (): ExecRequest => ({ script: `rm -rf ${folder}\n` })

export const readFileList = (stdout: string): string => {
  const list = stdout.trim()
  if (!/^[0-9a-f]{64}$/.test(list)) throw new Error("The sandbox didn’t list its files")
  return list
}

export const readComparison = (
  stdout: string
): { readonly result: CopyComparison; readonly differences: ReadonlyArray<string> } => {
  const [result = "", ...differences] = stdout.trim().split("\n")
  if (!isComparison(result)) throw new Error("The sandbox didn’t compare its files")
  return { result, differences }
}

const isComparison = (value: string): value is CopyComparison => comparisons.has(value)
