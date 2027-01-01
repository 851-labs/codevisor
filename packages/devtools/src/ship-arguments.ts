export interface ShipOptions {
  readonly review: boolean
  readonly takesBack: ReadonlyArray<string>
  readonly pullRequestDetails: ReadonlyArray<string>
}

export const shipUsage =
  "usage: bun run ship [--review] [--takes-back <numbers>] [--title <title>] [--body <body> | --body-file <path>]"

const detailFlags = new Set(["--title", "--body", "--body-file"])

export function parseShipArguments(argv: ReadonlyArray<string>): ShipOptions {
  const details: Array<string> = []
  let review = false
  let takesBack: Array<string> = []
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? ""
    const value = argv[index + 1]
    if (argument === "--review") review = true
    else if (argument === "--takes-back") {
      if (takesBack.length || !value || !/^[1-9]\d*(,[1-9]\d*)*$/.test(value)) {
        throw new Error(`${shipUsage} (pass --takes-back once with comma-separated PR numbers)`)
      }
      takesBack = value.split(",")
      if (new Set(takesBack).size !== takesBack.length)
        throw new Error("Duplicate PR in --takes-back")
      index += 1
    } else if (detailFlags.has(argument) && value !== undefined) {
      details.push(argument, value)
      index += 1
    } else throw new Error(`${shipUsage} (unknown argument ${argument})`)
  }
  return { review, takesBack, pullRequestDetails: details }
}
