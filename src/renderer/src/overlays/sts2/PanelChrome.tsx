import { useFloatingPanel, type FloatingPanel, type FloatingPanelOptions } from "../../hooks/useFloatingPanel"
import styled from 'styled-components'
import { dockAroundHud, type HudBounds } from './panelDocking'

/**
 * The shared vocabulary of a free-placed overlay panel: the mark that says
 * "grab here".
 *
 * This started inside FreeDeckTracker. It lives here because a second panel
 * (the attack forecast) is placed the same way, and two panels that move
 * identically must not learn to *look* like they move differently — a grip
 * drawn twice drifts apart at the first tweak.
 */

/**
 * The standard "this is a drag handle" mark, drawn rather than typed as a
 * braille glyph — a font's dot spacing is not ours to choose.
 *
 * Three spans in a two-wide grid, each casting a copy of itself 6px down, draw
 * a 2-wide by 3-tall dot field. The box is 9px square; the mark reads 15px
 * tall, because the bottom row is shadow. Anything centring it must allow for
 * that.
 */
export const PanelGrip = styled.div`
  display: grid;
  grid-template-columns: repeat(2, 3px);
  gap: 3px;
  flex: 0 0 auto;
  span {
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: oklch(1 0 0 / 45%);
    box-shadow: 0 6px 0 oklch(1 0 0 / 45%);
  }
`

/** The three spans PanelGrip expects, so callers cannot half-draw the mark. */
export function GripDots(): JSX.Element {
  return (
    <PanelGrip aria-hidden>
      <span />
      <span />
      <span />
    </PanelGrip>
  )
}



export function useHudPanel(key: string, options: FloatingPanelOptions, compact?: [number, number], obstacle?: HudBounds | null, fitContent = false) {
  const panel = useFloatingPanel(key, options)
  const p = panel.placement.free ? panel.placement : { ...panel.placement, ...options.defaults }
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(vw, compact?.[0] ?? Math.min(p.w, options.maxW ?? 900))
  const height = Math.min(vh, compact?.[1] ?? (options.aspect ? width / options.aspect : p.h))
  const right = p.ax === 'right'
  const bottom = p.ay === 'bottom'
  const dx = Math.max(0, Math.min(vw - width, vw * p.dx / 100))
  const limitH = fitContent && !p.resized && !compact ? 160 : height
  const dy = Math.max(0, Math.min(vh - limitH, vh * p.dy / 100))
  const naturalHeight = Math.min(height, vh - dy)
  const preferred = {
    left: right ? vw - width - dx : dx,
    top: bottom ? vh - naturalHeight - dy : dy,
    width, height: naturalHeight
  }
  // Manual placements, including a user drag or resize, always win.
  const box = p.free ? preferred : dockAroundHud(preferred, obstacle, vw, vh, compact?.[1] ?? options.minH ?? 120)
  const visibleHeight = box.height
  const visualX = right ? vw - width - box.left : box.left
  const visualY = bottom ? vh - visibleHeight - box.top : box.top
  panel.syncVisual(width, visibleHeight, box.left, box.top)
  const style: React.CSSProperties = {
    width, height: visibleHeight, boxSizing: 'border-box',
    left: right ? 'auto' : visualX, right: right ? visualX : 'auto',
    top: bottom ? 'auto' : visualY, bottom: bottom ? visualY : 'auto',
    ...(panel.dragging || panel.resizing ? { zIndex: 100 } : {})
  }
  const grip = {
    title: 'Drag to move · Double-click to reset size and position',
    style: { cursor: panel.dragging ? 'grabbing' : 'grab', touchAction: 'none' },
    onDoubleClick: panel.reset,
    ...panel.gripHandlers
  }
  return { ...panel, style, grip, width, height: visibleHeight, right, bottom }
}

export function PanelCorner({ panel, label }: { panel: FloatingPanel; label: string }): JSX.Element {
  const left = panel.placement.ax === 'right'
  const top = panel.placement.ay === 'bottom'
  return <Corner className="interactive" title={'Drag to resize ' + label} aria-label={'Resize ' + label}
    style={{ [left ? 'left' : 'right']: 0, [top ? 'top' : 'bottom']: 0,
      transform: `scale(${left ? -1 : 1}, ${top ? -1 : 1})`,
      cursor: left === top ? 'nwse-resize' : 'nesw-resize' }}
    {...panel.resizeHandlers} />
}

const Corner = styled.div`
  position: absolute;
  width: 17px;
  height: 17px;
  z-index: 8;
  touch-action: none;
  opacity: .65;
  background: linear-gradient(135deg, transparent 52%, #d9b677 53% 58%, transparent 59% 68%, #d9b677 69% 74%, transparent 75%);
  &:hover { opacity: 1; }
`
