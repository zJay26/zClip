/** A focused editor can still have a local value when a shortcut, AI command,
 * or native close arrives. Commit synchronously before reading the document. */
type CommitDraft = () => boolean
const drafts = new Set<CommitDraft>()

export function registerProjectDraft(commit: CommitDraft): () => void {
  drafts.add(commit)
  return () => { drafts.delete(commit) }
}

export function commitProjectDrafts(): boolean {
  for (const commit of [...drafts]) {
    if (!commit()) return false
  }
  return true
}
