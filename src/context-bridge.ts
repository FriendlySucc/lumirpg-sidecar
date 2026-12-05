import { renderStateForPrompt, type InternalState } from './internal-state.js'
import { ledgerModuleDisabled, renderLedgerForPrompt, visibleLedgerAgrees } from './ledger-projection.js'
import { offloadPrompt } from './prompt-offload.js'
import type { AtlasState, Tile } from './types.js'
import type { InterceptorResultDTO, LlmMessageDTO } from 'lumiverse-spindle-types'

const ROAD_KINDS = new Set(['road', 'path', 'door', 'stairs', 'transit', 'sea_route'])
const MAP_PROMPT_LIMIT = 720 // UTF-8 bytes
const MAP_INTRO = 'Nearby routes (read-only; charted is schematic, not witnessed; a route does not grant access).\n<lumiatlas_map_reference>'
const MAP_END = '</lumiatlas_map_reference>'

function mapLabel(name: string): string {
  const clean = name.replace(/\s+/gu, ' ').trim()
  if (!clean || Buffer.byteLength(clean) > 85) return ''
  return JSON.stringify(clean).replace(/[<>]/g, c => c === '<' ? '\\u003c' : '\\u003e')
}

function renderMapForPrompt(map?: AtlasState): string {
  if (!map || map.stale) return ''
  for (const scale of ['local', 'region', 'world'] as const) {
    const layer = map.maps[scale]
    const tiles = new Map<string, Tile | null>()
    for (const tile of layer.tiles) tiles.set(tile.id, tiles.has(tile.id) ? null : tile)
    const known = (t: Tile) => ['current', 'visited', 'known'].includes(t.status)
    const focus = tiles.get(layer.currentTileId ?? '')
    const here = focus && known(focus) ? focus : [...tiles.values()].find(t => t?.status === 'current')
    if (!here) continue
    const origin = mapLabel(here.name)
    if (!origin) continue
    const lines = [MAP_INTRO, `Here: ${origin}${here.basis === 'charted' ? ' (charted)' : ''}`]
    for (const {from, to, kind, basis} of layer.roads) {
      const other = tiles.get(from === here.id ? to : to === here.id ? from : '')
      if (!other || other === here || !other.name.trim() || !ROAD_KINDS.has(kind)) continue
      if (!known(other) && !(other.status === 'unexplored' && other.basis === 'charted')) continue
      const label = mapLabel(other.name)
      if (!label) continue
      const line = `${label} (${kind}${basis === 'charted' || other.basis === 'charted' ? ', charted' : ''}${other.status === 'unexplored' ? ', not player-known' : ''})`
      if (lines.includes(line) || Buffer.byteLength([...lines, line, MAP_END].join('\n')) > MAP_PROMPT_LIMIT) continue
      lines.push(line)
      if (lines.length === 5) break
    }
    if (lines.length > 2) return [...lines, MAP_END].join('\n')
  }
  return ''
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
    result.breakdown.push({ messageIndex: result.messages.length, name: 'LumiAtlas nearby routes' })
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
