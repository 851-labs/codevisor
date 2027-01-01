const ESCAPED = { "%": "%25", "\r": "%0D", "\n": "%0A" }
const MOST_FAILURES = 40
const MOST_CHARACTERS = 300

export function annotationOf(outputs) {
  const failures = outputs.flatMap(failuresIn)
  const shown = failures.slice(0, MOST_FAILURES)
  const hidden = failures.length - shown.length
  const lines = [`${failures.length} failed:`, ...shown, ...(hidden > 0 ? [`and ${hidden} more`] : [])]
  return `::error title=Failed tests::${escaped(lines.join("\n"))}`
}

function failuresIn({ names, output }) {
  const lines = output.split("\n")
  const failures = lines.flatMap((line, at) => {
    const reason = /^ {2}fail cases=\d+: (?:blood failure: )?(.*)/.exec(line)?.[1]
    return reason === undefined ? [] : [shortened(`${nameOf(lines[at - 1] ?? "")}: ${reason}`)]
  })
  return failures.length > 0 ? failures : [shortened(`No result from ${names.join(" ")}`)]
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
