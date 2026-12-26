/** Toggle HTML fullscreen on the preview card (the element marked data-preview-shell). */
export function togglePreviewFullscreen(): void {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined)
    return
  }
  const shell = document.querySelector<HTMLElement>('[data-preview-shell]')
  void shell?.requestFullscreen?.().catch(() => undefined)
}
