/**
 * Switch the native overlay between pass-through HUD mode and mouse-input mode.
 *
 * Electron's forward:true option forwards mouse movement while clicks still pass
 * through. Entering a visible interactive region turns input on; leaving it
 * releases input after a short grace period so moving between adjacent panels
 * does not flicker the native window state.
 */
let releaseTimer: ReturnType<typeof setTimeout> | null = null

export function activateOverlayInput(): void {
  if (releaseTimer) {
    clearTimeout(releaseTimer)
    releaseTimer = null
  }
  window.spectra.setInteractive(true)
}

export function releaseOverlayInput(): void {
  if (releaseTimer) clearTimeout(releaseTimer)
  releaseTimer = setTimeout(() => {
    releaseTimer = null
    window.spectra.setInteractive(false)
  }, 140)
}
