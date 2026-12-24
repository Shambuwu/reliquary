/** CSS-pixel viewport bounds of an occupied overlay panel. */
export interface HudBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface HudBox {
  left: number
  top: number
  width: number
  height: number
}

export function sameHudBounds(a: HudBounds | null, b: HudBounds | null): boolean {
  return a === b || (!!a && !!b &&
    a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom)
}

/** Conservatively round outward, not to the nearest pixel, so CSS shadows can be
 * given a separate small gap and fractional positions do not churn state. */
export function occupiedHudBounds(rects: readonly HudBounds[]): HudBounds | null {
  const valid = rects.filter(r => [r.left, r.top, r.right, r.bottom].every(Number.isFinite) &&
    r.right > r.left && r.bottom > r.top)
  if (!valid.length) return null
  return {
    left: Math.floor(Math.min(...valid.map(r => r.left))),
    top: Math.floor(Math.min(...valid.map(r => r.top))),
    right: Math.ceil(Math.max(...valid.map(r => r.right))),
    bottom: Math.ceil(Math.max(...valid.map(r => r.bottom)))
  }
}

/** Dock an untouched watchlist only when its preferred box intersects the deck
 * tracker. Prefer its original column, shrinking the scrollable panel down to
 * its minimum usable height if necessary. Otherwise try a neighboring region.
 * This handles one obstacle, not a global HUD packing problem; if the viewport
 * has no usable slot, leave placement alone so the user can move the watchlist. */
export function dockAroundHud(
  preferred: HudBox,
  obstacle: HudBounds | null | undefined,
  vw: number,
  vh: number,
  minHeight: number
): HudBox {
  if (!obstacle || ![obstacle.left, obstacle.top, obstacle.right, obstacle.bottom, vw, vh].every(Number.isFinite) ||
      obstacle.right <= 0 || obstacle.bottom <= 0 || obstacle.left >= vw || obstacle.top >= vh ||
      obstacle.right <= obstacle.left || obstacle.bottom <= obstacle.top) return preferred
  const gap = 12
  const blocked = {
    left: Math.max(0, obstacle.left - gap),
    top: Math.max(0, obstacle.top - gap),
    right: Math.min(vw, obstacle.right + gap),
    bottom: Math.min(vh, obstacle.bottom + gap)
  }
  if (preferred.left + preferred.width <= blocked.left || preferred.left >= blocked.right ||
      preferred.top + preferred.height <= blocked.top || preferred.top >= blocked.bottom) return preferred

  const usableHeight = Math.min(preferred.height, minHeight)
  const belowHeight = Math.min(preferred.height, vh - blocked.bottom)
  if (belowHeight >= usableHeight) return { ...preferred, top: blocked.bottom, height: belowHeight }
  if (blocked.right + preferred.width <= vw) return { ...preferred, left: blocked.right }
  const aboveHeight = Math.min(preferred.height, blocked.top)
  if (aboveHeight >= usableHeight) {
    return { ...preferred, top: Math.min(preferred.top, blocked.top - aboveHeight), height: aboveHeight }
  }
  if (blocked.left >= preferred.width) return { ...preferred, left: blocked.left - preferred.width }
  return preferred
}
