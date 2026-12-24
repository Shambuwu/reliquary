import { useCallback, useLayoutEffect, type RefObject } from 'react'
import { occupiedHudBounds, type HudBounds } from './panelDocking'

/** One shared measurement path for both tracker variants and their reopen tabs.
 * Size changes (including the movable tracker spring) are observed; explicit
 * position revisions cover dragging/anchoring and window resize covers percent
 * offsets. Extras can reserve the classic tracker's separate control rail. */
export function usePanelBounds(
  panelRef: RefObject<HTMLElement>,
  collapsedRef: RefObject<HTMLElement>,
  hidden: boolean,
  positionKey: string,
  onBoundsChange?: (bounds: HudBounds | null) => void,
  extraPanelRef?: RefObject<HTMLElement>
): void {
  const elements = useCallback((): HTMLElement[] => {
    const refs = hidden ? [collapsedRef] : [panelRef, extraPanelRef]
    return refs.flatMap(ref => ref?.current ? [ref.current] : [])
  }, [panelRef, collapsedRef, hidden, extraPanelRef])
  const report = useCallback((): void => {
    onBoundsChange?.(occupiedHudBounds(elements().map(el => el.getBoundingClientRect())))
  }, [elements, onBoundsChange])

  useLayoutEffect(() => {
    if (!onBoundsChange) return
    const observed = elements()
    const observer = new ResizeObserver(report)
    for (const el of observed) {
      observer.observe(el)
      el.addEventListener('transitionend', report)
    }
    window.addEventListener('resize', report)
    return () => {
      observer.disconnect()
      for (const el of observed) el.removeEventListener('transitionend', report)
      window.removeEventListener('resize', report)
    }
  }, [elements, onBoundsChange, report])
  // A move may change position without changing observed size.
  useLayoutEffect(report, [report, positionKey])
  // No stale obstruction after disabling/switching trackers or going offscreen.
  useLayoutEffect(() => () => onBoundsChange?.(null), [onBoundsChange])
}
