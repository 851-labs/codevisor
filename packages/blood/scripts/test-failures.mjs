const ESCAPED = { "%": "%25", "\r": "%0D", "\n": "%0A" }
const MOST_FAILURES = 40
const MOST_CHARACTERS = 300
const REFUSED = /^refused (.+?): (.*)/
const SAME_REASON = "same as above"

export function annotationOf(outputs) {
  const failures = outputs.flatMap(failuresIn)
  const shown = failures.slice(0, MOST_FAILURES)
  const hidden = failures.length - shown.length
  const lines = [`${failures.length} failed:`, ...shown, ...(hidden > 0 ? [`and ${hidden} more`] : [])]
  return `::error title=Failed tests::${escaped(lines.join("\n"))}`
}

export function noticeOf(words) {
  return `::warning title=Tests left out::${escaped(words.join("\n"))}`
}

function failuresIn({ names, output }) {
  const lines = output.split(/\r?\n/)
  const failures = [...failedIn(lines), ...refusedIn(lines)]
  return failures.length > 0 ? failures : [shortened(`No result from ${names.join(" ")}`)]
}

function failedIn(lines) {
  return lines.flatMap((line, at) => {
    const reason = /^ {2}fail cases=\d+: (?:blood failure: )?(.*)/.exec(line)?.[1]
    return reason === undefined ? [] : [shortened(`${nameOf(lines[at - 1] ?? "")}: ${reason}`)]
  })
}

function refusedIn(lines) {
  const refused = []
  for (const [at, line] of lines.entries()) {
    const [, name, reason] = REFUSED.exec(line) ?? []
    if (name === undefined) continue

    const last = refused.at(-1)
    if (reason === SAME_REASON && last !== undefined) last.others += 1
    else refused.push({ name, others: 0, reason: causeBelow(lines, at) ?? reason })
  }
  return refused.map(({ name, others, reason }) => shortened(`${name}${othersIn(others)} couldn't run: ${reason}`))
}

function causeBelow(lines, at) {
  const below = lines.slice(at + 1)
  const end = below.findIndex((line) => REFUSED.test(line) || line.startsWith("listed="))
  return below.slice(0, Math.max(end, 0)).find((line) => line.includes("error: "))
}

function othersIn(count) {
  return count === 0 ? "" : ` and ${count} more`
}

function nameOf(line) {
  return line.replace(/ \(depth \d+, .*$/, "")
}

function shortened(text) {
  return text.length > MOST_CHARACTERS ? `${text.slice(0, MOST_CHARACTERS)}…` : text
}

function escaped(text) {
  return text.replace(/[%\r\n]/g, (character) => ESCAPED[character])
}
