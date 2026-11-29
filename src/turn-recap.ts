import { nodeText, sectionRoot, type InternalState } from './internal-state.js'
import { cleanText } from './geometry.js'
import type { AtlasState } from './types.js'

export function summarizeTurn(before: InternalState, after: InternalState, oldAtlas: AtlasState, newAtlas: AtlasState): string[] {
  const changes: string[] = []
  const field = (state: InternalState, section: string, name: string): string => {
    const xml = state.sections[section]
    if (!xml) return ''
    const nodes = sectionRoot(xml, section).children.filter(n => n.name === name && !n.children.length)
    return nodes.length === 1 ? cleanText(nodeText(xml, nodes[0]), 130) : ''
  }
  for (const [section, key, label] of [
    ['world', 'loc', 'Location'], ['world', 'user_pos', 'Position'],
    ['world', 'date', 'Date'], ['world', 'time', 'Time'], ['world', 'weather', 'Weather'],
    ['inv', 'status', 'Condition'],
  ]) {
    const next = field(after, section, key)
    if (next && next !== field(before, section, key)) changes.push(`${label}: ${next}`)
  }
  for (const [section, key, label] of [['inv','inv','Backpack'], ['inv','titles','Traits']]) {
    if (field(after, section, key) !== field(before, section, key)) changes.push(`${label} updated`)
  }
  const old = oldAtlas.maps.local, next = newAtlas.maps.local
  if (old.id !== next.id || old.currentTileId !== next.currentTileId) {
    const tile = next.tiles.find(t => t.id === next.currentTileId)
    if (tile) changes.push(`Map: ${tile.name}`)
  }
  if (changes.length === 0 && (Object.keys(after.sections).some(k => k !== 'world' && after.sections[k] !== before.sections[k]) || JSON.stringify(oldAtlas.maps) !== JSON.stringify(newAtlas.maps))) changes.push('Atlas records updated')
  return changes
}
