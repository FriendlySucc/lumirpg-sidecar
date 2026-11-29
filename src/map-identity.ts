import type { MapLayer } from './types.js'

const label = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

/** IDs can change on a redraw. Never equate different maps by title alone. */
export function sameMapZone(a: MapLayer, b: MapLayer): boolean {
  if (a.scale !== b.scale) return false
  if (a.id === b.id) return true
  const name = label(a.name)
  const otherName = label(b.name)
  if (!name || !otherName) return false
  const anchors = (layer: MapLayer) => new Set(layer.tiles.map(tile => label(tile.name)).filter(Boolean))
  const left = anchors(a), right = anchors(b)
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left]
  if (name === otherName && smaller.size && (smaller.size > 1 || larger.size === 1) &&
      [...smaller].every(anchor => larger.has(anchor))) return true

  // Local redraws may change both the title and the tile inventory. Require
  // a shared place prefix, matching focus, and two other named landmarks.
  if (a.scale !== 'local') return false
  const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? []
  const aWords = words(name), bWords = words(otherName)
  const prefix = aWords.filter((_, i) => aWords.slice(0, i + 1).every((word, j) => word === bWords[j])).join(' ')
  if (prefix.split(' ').length < 2) return false
  const focus = (layer: MapLayer) => words(label(layer.tiles.find(tile => tile.id === layer.currentTileId)?.name ?? '')).join(' ')
  const leftFocus = focus(a), rightFocus = focus(b)
  if (!leftFocus || !rightFocus || (leftFocus !== rightFocus && leftFocus !== `${prefix} ${rightFocus}` && rightFocus !== `${prefix} ${leftFocus}`)) return false
  return [...smaller].filter(anchor => larger.has(anchor) && ![leftFocus, rightFocus].includes(words(anchor).join(' '))).length >= 2
}