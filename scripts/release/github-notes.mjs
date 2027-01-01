export const githubBodyLimit = 125_000

const linkAfterPullRequest = / \(\[[0-9a-f]{7}\]\([^)]+\)\)$/
const endsWithPullRequest = /\(#\d+\)$/

export function githubNotes(notes, completeNotes, limit = githubBodyLimit) {
  const lines = notes.split("\n").map(compactLine)
  const body = lines.join("\n")
  if (body.length <= limit) return body

  const ending = `\n\nEarlier changes are in the [complete notes](${completeNotes}).\n`
  return linesWithin(lines, limit - ending.length).join("\n") + ending
}

export function completeNotesUrl(origin, version) {
  const tag = `v${version}`
  return `${origin}/updates/${tag}/release-notes-${tag}.md`
}

function compactLine(line) {
  const withoutLink = line.replace(linkAfterPullRequest, "")
  if (endsWithPullRequest.test(withoutLink)) return withoutLink
  return line
}

function linesWithin(lines, limit) {
  let length = 0
  const end = lines.findIndex((line) => {
    length += line.length + 1
    return length > limit
  })
  return lines.slice(0, end)
}
