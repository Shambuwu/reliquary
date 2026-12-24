/** Conservative viewport guard, not a reconstruction of Godot transforms/clipping. */
export function hasVisibleCardBounds(bounds: { x: number; y: number; w: number; h: number }): boolean {
  const { x, y, w, h } = bounds
  return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 &&
    x - w / 2 >= 0 && y - h / 2 >= 0 && x + w / 2 <= 1 && y + h / 2 <= 1
}
