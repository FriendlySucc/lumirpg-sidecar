import { nodeText, sectionRoot, type InternalState } from './internal-state.js'
import { cleanText } from './geometry.js'
import type { AtlasState } from './types.js'
import { projectAnalyzeState } from './analyze-state.js'

function table(data: unknown): Record<string, unknown> {
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
}

function inventoryRecap(before?: string, after?: string): string[] {
  if (before === after) return []
  const unpack = (xml?: string) => xml ? projectAnalyzeState({sections:{inv:xml}}).inv : {}
  const old = unpack(before), next = unpack(after)
  const changes: string[] = []
  const aItems = table(old.items), bItems = table(next.items)
  for (const id of new Set([...Object.keys(aItems), ...Object.keys(bItems)])) {
    const a = table(aItems[id]), b = table(bItems[id])
    const name = cleanText(b.name ?? a.name, 100)
    if (!name || JSON.stringify(a) === JSON.stringify(b)) continue
    if (!Object.hasOwn(aItems, id)) changes.push(`Added: ${name}${b.quantity ? ` ×${b.quantity}` : ''}`)
    else if (!Object.hasOwn(bItems, id)) changes.push(`Removed: ${name}`)
    else {
      const details: string[] = []
      if (a.quantity !== b.quantity) details.push(a.quantity && b.quantity ? `×${a.quantity} → ×${b.quantity}` : b.quantity ? `Count recorded: ×${b.quantity}` : 'Count no longer recorded')
      if (a.parent !== b.parent || a.placement !== b.placement || a.place !== b.place) {
        const place = b.parent ? table(bItems[String(b.parent)]).name : [b.placement, b.place].filter(Boolean).join(' · ')
        details.push(cleanText(place, 100) || 'Placement updated')
      }
      if (a.condition !== b.condition) details.push(b.condition ? cleanText(b.condition, 100) : 'Condition no longer recorded')
      changes.push(`${name}: ${details.join('; ') || 'details updated'}`)
    }
  }
  const aWallet = table(old.wallet), bWallet = table(next.wallet)
  for (const [currency, amount] of Object.entries(bWallet)) {
    const previous = aWallet[currency]
    if (amount !== previous) changes.push(`${currency}: ${previous === undefined ? '' : `${previous} → `}${amount}`)
  }
  for (const currency of Object.keys(aWallet)) {
    if (!Object.hasOwn(bWallet, currency)) changes.push(`${currency}: balance no longer recorded`)
  }
  return changes.length > 6 ? [...changes.slice(0, 6), `+${changes.length - 6} more inventory changes`] : changes
}

export function summarizeTurn(before: InternalState, after: InternalState, oldAtlas: AtlasState, newAtlas: AtlasState): string[] {
  const changes: string[] = []
  const field = (state: InternalState, section: string, name: string): string => {
    const xml = state.sections[section]
    if (!xml) return ''
    const nodes = sectionRoot(xml, section).children.filter(n => n.name === name && !n.children.length)
    if (nodes.length !== 1) return ''
    // Legacy annotations are valid. A recap must not veto an otherwise valid patch.
    try { return cleanText(nodeText(xml, nodes[0]), 130) } catch { return '' }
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
  changes.push(...inventoryRecap(before.sections.inv, after.sections.inv))
  const old = oldAtlas.maps.local, next = newAtlas.maps.local
  if (old.id !== next.id || old.currentTileId !== next.currentTileId) {
    const tile = next.tiles.find(t => t.id === next.currentTileId)
    if (tile) changes.push(`Map: ${tile.name}`)
  }
  if (changes.length === 0 && (Object.keys(after.sections).some(k => k !== 'world' && after.sections[k] !== before.sections[k]) || JSON.stringify(oldAtlas.maps) !== JSON.stringify(newAtlas.maps))) changes.push('Atlas records updated')
  return changes
}
