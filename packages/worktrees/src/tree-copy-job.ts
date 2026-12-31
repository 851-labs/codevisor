export type CopyJob =
  | { readonly kind: "measure"; readonly source: string }
  | {
      readonly kind: "copy"
      readonly source: string
      readonly destination: string
      readonly trustBefore?: number | undefined
    }

export const copyJobArguments = (job: CopyJob): ReadonlyArray<string> => {
  if (job.kind === "measure") return [job.kind, job.source]
  const { kind, source, destination, trustBefore } = job
  return [kind, source, destination, ...(trustBefore === undefined ? [] : [String(trustBefore)])]
}

export const copyJobFrom = (args: ReadonlyArray<string>): CopyJob => {
  const [kind, source, destination, trustBefore] = args
  if (kind === "measure" && source !== undefined) return { kind, source }
  if (kind !== "copy" || source === undefined || destination === undefined) {
    throw new Error("Expected: measure <folder> or copy <from> <to> [trust-before]")
  }
  return {
    kind,
    source,
    destination,
    ...(trustBefore === undefined ? {} : { trustBefore: Number(trustBefore) })
  }
}
