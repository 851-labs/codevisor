export type FileErrorCode =
  | "binary_file"
  | "file_conflict"
  | "file_in_use"
  | "file_too_large"
  | "name_taken"
  | "not_a_file"
  | "permission_denied"

export class FileError extends Error {
  override readonly name = "FileError"

  constructor(
    message: string,
    readonly code: FileErrorCode
  ) {
    super(message)
  }
}

export const errorCode = (cause: unknown): string | undefined => {
  if (typeof cause !== "object" || cause === null || !("code" in cause)) return undefined
  return typeof cause.code === "string" ? cause.code : undefined
}
