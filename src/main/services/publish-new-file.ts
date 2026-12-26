import fs from 'node:fs/promises'

/** Publish a fully written, fsynced temp file in the destination directory.
 * Never replace a racing destination. A failed publication leaves the temp
 * file owned by the caller, which should always clean it up in finally. */
export async function publishNewFile(tempPath: string, outputPath: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  try {
    await fs.link(tempPath, outputPath)
  } catch (error) {
    // FAT/exFAT and restricted Windows folders can reject hard links.
    // Preserve the no-clobber guarantee on those destinations as well.
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    signal?.throwIfAborted()
    await fs.copyFile(tempPath, outputPath, fs.constants.COPYFILE_EXCL)
  }
  await fs.unlink(tempPath).catch(() => {})
}
