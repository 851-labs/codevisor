import { execFileSync } from "node:child_process"

type Reversions = Map<string, Array<string>>

function readChanges(
  cwd: string,
  command: string,
  args: Array<string>,
  visit: (pr: string, path: string, before: string, after: string) => void
): void {
  const raw = execFileSync(
    "git",
    [command, "--raw", "--no-abbrev", "--no-renames", "-z", ...args, "--"],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  )
  const fields = raw.split("\0").values()
  let pr = ""
  for (const field of fields) {
    if (field.startsWith("subject ")) {
      pr =
        /\(#(\d+)\)$/.exec(field)?.[1] ??
        /^subject Merge pull request #(\d+)\b/.exec(field)?.[1] ??
        ""
      continue
    }
    if (!field) continue
    const [, , before, after] = field.split(" ")
    const path = fields.next().value
    if (!before || !after || !path) throw new Error("Cannot read Git changes for the ship check")
    if (before !== after) visit(pr, path, before, after)
  }
}

export function takenBackMerges(cwd: string, base: string, head = "HEAD"): Reversions {
  const files = new Map<string, string>()
  readChanges(cwd, "diff", [base, head], (_, path, _before, after) => files.set(path, after))
  const matches: Reversions = new Map()
  readChanges(
    cwd,
    "log",
    [
      "--first-parent",
      "--diff-merges=first-parent",
      "--max-count=50",
      "--extended-regexp",
      "--grep=\\(#[0-9]+\\)$|^Merge pull request #[0-9]+",
      "--format=subject %s",
      base
    ],
    (pr, path, before) => {
      if (!pr || files.get(path) !== before) return
      const paths = matches.get(pr) ?? []
      paths.push(path)
      matches.set(pr, paths)
    }
  )
  return matches
}

export function checkTakenBackMerges(matches: Reversions, allowed: ReadonlyArray<string>): void {
  const numbers = [...matches.keys()].toSorted((a, b) => Number(a) - Number(b))
  if (numbers.length === allowed.length && numbers.every((pr) => allowed.includes(pr))) return
  if (numbers.length === 0) throw new Error("No recent merges are taken back. Remove --takes-back.")
  throw new Error(
    [
      "This branch restores files to their contents before these merges on main.",
      ...numbers.map((pr) => [`#${pr}`, ...matches.get(pr)!.map((path) => `  ${path}`)].join("\n")),
      "Another worktree may have moved origin/main before git reset --soft origin/main.",
      "Recover the original branch tip from git reflog and rebase the original commits onto origin/main.",
      'To squash instead, start from that original tip and use git reset --soft "$(git merge-base HEAD origin/main)" before committing and rebasing.',
      `If intentional, ship again with exactly --takes-back ${numbers.join(",")}.`
    ].join("\n")
  )
}

export function discloseReversions(body: string, numbers: ReadonlyArray<string>): string {
  const line = `Takes back ${numbers.map((pr) => "#" + pr).join(", ")}.`
  if (body.split("\n").includes(line)) return body
  return [body.trimEnd(), line].filter(Boolean).join("\n\n")
}
