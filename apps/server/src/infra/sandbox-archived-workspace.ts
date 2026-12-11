export interface ArchivedWorkspace {
  readonly workspaceId: string
  readonly name: string
  readonly projectId: string
  readonly sandboxId: string
  readonly archivedAt?: string
}
