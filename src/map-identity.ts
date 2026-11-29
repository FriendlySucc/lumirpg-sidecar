import type { MapLayer } from './types.js'

const label = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

/** IDs can change on a redraw. Never equate different maps by title alone. */
export function sameMapZone(a: MapLayer, b: MapLayer): boolean {
  if (a.scale !== b.scale) return false
  if (a.id === b.id) return true
  const name = label(a.name)
  if (!name || name !== label(b.name)) return false
  const anchors = (layer: MapLayer) => new Set(layer.tiles.map(tile => label(tile.name)).filter(Boolean))
  const left = anchors(a), right = anchors(b)
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left]
  if (!smaller.size || (smaller.size === 1 && larger.size !== 1)) return false
  return [...smaller].every(anchor => larger.has(anchor))
}