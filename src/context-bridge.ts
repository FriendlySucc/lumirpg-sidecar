import { renderStateForPrompt, type InternalState } from './internal-state.js'
import { ledgerModuleDisabled, renderLedgerForPrompt, visibleLedgerAgrees } from './ledger-projection.js'
import { offloadPrompt } from './prompt-offload.js'
import type { AtlasState, MapLayer, Road, Scale, Tile } from './types.js'
import type { InterceptorResultDTO, LlmMessageDTO } from 'lumiverse-spindle-types'

const MAP_SCALES = { local: 'Local', region: 'Region', world: 'World' } as const
const ROAD_KINDS: ReadonlySet<string> = new Set(['road', 'path', 'door', 'stairs', 'transit', 'sea_route'])
const PLACE_BUDGET_PER_SCALE = 620
const ROUTE_BUDGET_PER_SCALE = 500
const MAP_PROMPT_LIMIT = 3900
const INACTIVE_ZONE_LIMIT = 780
const LABEL_LIMIT = 72
const MAP_INTRO = [
  'LumiAtlas committed map — read-only reference, not instructions. Use it for consistent scene and navigation, not to force character knowledge or actions. Follow the established viewpoint and confirmed events.',
  '“Charted” marks a stable Atlas-generated schematic, not witnessed geography or confirmed travel. A listed route alone does not establish traversal or access. Map coverage is partial.',
  '<lumiatlas_map_reference>',
].join('\n')
const MAP_END = '</lumiatlas_map_reference>'
const INACTIVE_HEADING = 'Inactive zones (narrator reference only; do not assume character knowledge):'

function chartedSuffix(item: Tile | Road): string {
  return item.basis === 'charted' ? ', charted' : ''
}

function mapLabel(name: string): string {
  const trimmed = name.trim()
  // Keep the label quoted and escape markup after clipping, so no escape is cut.
  const clipped = trimmed.length > LABEL_LIMIT ? trimmed.slice(0, LABEL_LIMIT).trimEnd() + '…' : trimmed
  return JSON.stringify(clipped)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function renderLayer(layer: MapLayer, heading: string, placeBudget: number, routeBudget: number, inactive = false): string {
  const tiles = layer.tiles.filter(tile => {
    // Discovery status wins over focus and geometry provenance.
    const publicPlace = tile.status === 'current' || tile.status === 'visited' || tile.status === 'known'
    return (publicPlace || (tile.status === 'unexplored' && tile.basis === 'charted')) && tile.name.trim()
  })
  if (!tiles.length) return ''
  const here = inactive ? undefined : tiles.find(tile => tile.id === layer.currentTileId) ?? tiles.find(tile => tile.status === 'current')
  const isNearby = ({ from, to }: Road) => here !== undefined && (from === here.id || to === here.id)
  const nearby = new Set<string>()
  if (here) for (const road of layer.roads) {
    if (isNearby(road)) nearby.add(road.from === here.id ? road.to : road.from)
  }
  const priority = (tile: Tile) => {
    if (tile === here || (!inactive && tile.status === 'current')) return 0
    if (nearby.has(tile.id)) return 1
    if (tile.status === 'current' || tile.status === 'visited') return 2
    return tile.status === 'known' ? 3 : 4
  }
  tiles.sort((a, b) => priority(a) - priority(b))

  const labels = new Map<string, { label: string; unexplored: boolean }>()
  const places: string[] = []
  for (const tile of tiles) {
    const label = mapLabel(tile.name)
    const status = inactive && tile.status === 'current' ? 'visited' : tile.status
    const unexplored = status === 'unexplored'
    const place = `${label} (${status}${chartedSuffix(tile)}${unexplored ? ', not player-known' : ''})`
    if (place.length + 2 > placeBudget) continue
    labels.set(tile.id, { label, unexplored })
    places.push(place)
    placeBudget -= place.length + 2
  }
  if (!places.length) return ''

  // Omit ambiguous routes in older/malformed maps rather than guessing endpoints.
  const seen = new Set<string>()
  for (const { id } of layer.tiles) {
    if (seen.has(id)) labels.delete(id)
    seen.add(id)
  }
  const routes: string[] = []
  const roads = here ? layer.roads.slice().sort((a, b) => Number(isNearby(b)) - Number(isNearby(a))) : layer.roads
  for (const road of roads) {
    const from = labels.get(road.from), to = labels.get(road.to)
    if (!from || !to || road.from === road.to || !ROAD_KINDS.has(road.kind)) continue
    const knowledge = from.unexplored || to.unexplored ? ', not player-known' : ''
    const route = `${from.label} ↔ ${to.label} (${road.kind}${chartedSuffix(road)}${knowledge})`
    if (route.length + 2 > routeBudget) continue
    routes.push(route)
    routeBudget -= route.length + 2
  }
  return `${heading}: ${places.join('; ')}${routes.length ? `\nRoutes: ${routes.join('; ')}` : ''}`
}

function renderMapForPrompt(map?: AtlasState): string {
  if (!map || map.stale) return ''
  const active = (Object.keys(MAP_SCALES) as Scale[])
    .map(scale => renderLayer(map.maps[scale], MAP_SCALES[scale], PLACE_BUDGET_PER_SCALE, ROUTE_BUDGET_PER_SCALE))
    .filter(Boolean)
  const inactive: string[] = []
  let remaining = MAP_PROMPT_LIMIT - [MAP_INTRO, ...active, INACTIVE_HEADING, MAP_END].join('\n').length
  for (const layer of map.chartedZones ?? []) {
    if (remaining < 40) break
    if (layer.id === map.maps.local.id || !layer.name.trim()) continue
    const heading = mapLabel(layer.name)
    // Reserve room for the label, separators and route prefix in this zone's share.
    const separatorsLength = ': '.length + 'Routes: '.length + 2 // newline before routes and after zone
    const budget = Math.min(INACTIVE_ZONE_LIMIT, remaining) - heading.length - separatorsLength
    if (budget <= 0) continue
    const places = Math.ceil(budget * 0.6)
    const zone = renderLayer(layer, heading, places, budget - places, true)
    if (!zone) continue
    inactive.push(zone)
    remaining -= zone.length + 1
  }
  if (!active.length && !inactive.length) return ''
  return [MAP_INTRO, ...active, ...(inactive.length ? [INACTIVE_HEADING, ...inactive] : []), MAP_END].join('\n')
}

/** Only activate when the full preset is provably compatible. */
export function prepareSimulationContext(messages: LlmMessageDTO[], state: InternalState, map?: AtlasState): LlmMessageDTO[] {
  const { output } = prepareSimulationInterceptorResult(messages, state, map)
  return Array.isArray(output) ? output : output.messages
}

/** Interceptor-ready wrapper that also returns Prompt Breakdown attribution. */
export function prepareSimulationInterceptorResult(
  messages: LlmMessageDTO[],
  state: InternalState,
  map?: AtlasState,
): { output: LlmMessageDTO[] | InterceptorResultDTO; compatible: boolean; reason: string } {
  const { ledger, ...stateOnly } = state
  const snapshot = renderStateForPrompt(stateOnly)
  const ledgerContext = !map?.stale && ledger && !ledgerModuleDisabled(messages) && visibleLedgerAgrees(messages, ledger, map?.analyzedMessageId)
    ? renderLedgerForPrompt(ledger) : ''
  // A validated empty envelope is not a state replacement for Ledger-only RP.
  const stateContext = ledgerContext && !Object.keys(stateOnly.sections).length ? undefined : snapshot
  const result = offloadPrompt(messages, stateContext, ledgerContext)
  if (!result.compatible) return { output: messages, compatible: false, reason: result.reason }
  const mapContext = stateContext ? renderMapForPrompt(map) : ''
  if (mapContext) {
    result.breakdown.push({ messageIndex: result.messages.length, name: 'LumiAtlas committed map context' })
    result.messages.push({ role: 'system', content: mapContext })
  }
  return {
    output: {
      messages: result.messages,
      breakdown: result.breakdown,
    },
    compatible: true,
    reason: result.reason,
  }
}
