export const minCanvasZoom = 1e-8
export const maxCanvasZoom = 3

const right = rect => rect.x + rect.width
const bottom = rect => rect.y + rect.height
const gap = 26

export const containsRect = (area, rect) => rect.x >= area.x && rect.y >= area.y &&
  right(rect) <= right(area) && bottom(rect) <= bottom(area)

export const overlapsRect = (a, b) => a.x < right(b) && right(a) > b.x && a.y < bottom(b) && bottom(a) > b.y

export function worldRect(frame, { x, y, zoom }) {
  return { x: (frame.x - x) / zoom, y: (frame.y - y) / zoom, width: frame.width / zoom, height: frame.height / zoom }
}

export function enclosingRect(rectangles) {
  const x = Math.min(...rectangles.map(rect => rect.x))
  const y = Math.min(...rectangles.map(rect => rect.y))
  return { x, y, width: Math.max(...rectangles.map(right)) - x, height: Math.max(...rectangles.map(bottom)) - y }
}

function freeSlot(area, boxes, size) {
  // A slot can start at the top of the area or below a node. Scan each row from the left.
  const rows = [...new Set([area.y, ...boxes.map(box => bottom(box) + gap)])]
    .filter(y => y >= area.y && y + size.height <= bottom(area)).sort((a, b) => a - b)
  const columns = [...boxes].sort((a, b) => a.x - b.x)
  for (const y of rows) {
    let x = area.x
    for (const box of columns) {
      if (y >= bottom(box) + gap || y + size.height + gap <= box.y || x >= right(box) + gap) continue
      if (x + size.width + gap <= box.x) break
      x = right(box) + gap
    }
    if (x + size.width <= right(area)) return { x, y }
  }
  return null
}

export function placeNode(area, boxes, size, visibleBounds) {
  const slot = freeSlot(area, boxes, size)
  if (slot) return slot
  if (!visibleBounds) return { x: area.x, y: area.y }

  const { x, y, width, height } = visibleBounds
  const beside = freeSlot({ x: x + width + gap, y, width: Infinity, height: size.height }, boxes, size)
  const below = freeSlot({ x, y: y + height + gap, width: size.width, height: Infinity }, boxes, size)
  const horizontalScale = Math.min(area.width / (right({ ...beside, ...size }) - x), area.height / Math.max(height, size.height))
  const verticalScale = Math.min(area.width / Math.max(width, size.width), area.height / (bottom({ ...below, ...size }) - y))
  return horizontalScale >= verticalScale ? beside : below
}
