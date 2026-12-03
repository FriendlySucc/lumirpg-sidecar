import { describe, expect, test } from 'bun:test'
import { prepareSimulationContext, prepareSimulationInterceptorResult } from '../src/context-bridge.js'
import { emptyAtlasState } from '../src/geometry.js'
import type { Road, Tile, TileStatus } from '../src/types.js'

const messages = [{ role: 'user' as const, content: 'Continue the story.' }]
const state = { sections: { world: '<state:world><loc>Market</loc></state:world>' } }

function tile(id: string, name: string, status: TileStatus, extras: Partial<Tile> = {}): Tile {
  return {
    id, name, status, kind: 'district', x: -110, y: 115, w: 15, h: 20, floor: 0,
    sizeLabel: 'Hidden dimensions', summary: 'Secret map summary', features: ['Secret map feature'],
    pins: [], connections: [], ...extras,
  }
}

function road(from: string, to: string, extras: Partial<Road> = {}): Road {
  return { from, to, kind: 'road', ...extras }
}

describe('canonical state hand-off to RP', () => {
  test('injects read-only canonical state into clean RP-only prompts without a template', () => {
    const messages = [{ role: 'user' as const, content: 'Continue the story.' }]
    const result = prepareSimulationContext(messages, {
      sections: {
        world: '<state:world><loc>Market</loc></state:world>',
        offscreen_agendas: '<state:offscreen_agendas><ent_off><name>Casey</name><loc>Harbor</loc><agenda>Working</agenda></ent_off></state:offscreen_agendas>',
      },
    })
    expect(result.length).toBe(2)
    expect(result[0]).toBe(messages[0])
    expect(result[1].role).toBe('system')
    expect(result[1].content).toContain('<lumiatlas_reference_data>')
    expect(result[1].content).toContain('&lt;loc&gt;Market&lt;/loc&gt;')
    expect(result[1].content).toContain('Casey')
  })

  test('fails closed when a prompt contains unresolved state-generation instructions', () => {
    const messages = [
      { role: 'system' as const, content: 'You must output <internal_states> at the end.' },
      { role: 'user' as const, content: 'Continue the story.' },
    ]
    expect(prepareSimulationContext(messages, { sections: { world: '<state:world><loc>Market</loc></state:world>' } })).toBe(messages)
  })
})

describe('committed map hand-off to RP', () => {
  test('appends the public map separately, without treating drafted geography as witnessed travel', () => {
    const map = emptyAtlasState('private-chat-id')
    map.currentLocation = 'Unverified location string'
    map.maps.local.name = 'Secret layer title'
    map.maps.local.currentTileId = 'council-vault' // A focus pointer must not override discovery status.
    map.maps.local.tiles = [
      tile('market', 'Market Square', 'current', { pins: [
        { id: 'hidden-pin-id', name: 'Unseen Courier', x: 0.1234, y: 0.9876, note: 'Nobody saw the delivery.' },
      ] }),
      tile('quay', 'East Quay', 'visited'),
      tile('workshops', 'Artisans & <Glass>', 'known', { basis: 'charted' }),
      tile('council-vault', 'Council Vault', 'locked'),
      tile('lost-shrine', 'Lost Shrine', 'rumored'),
      tile('private-cellar', 'Private Cellar', 'unexplored'),
      tile('public-lobby', 'Charted Lobby', 'unexplored', {basis:'charted'}),
    ]
    map.maps.local.roads = [
      road('market', 'quay'),
      road('market', 'workshops', { basis: 'charted' }),
      road('market', 'council-vault'),
      road('lost-shrine', 'market'),
      road('market', 'private-cellar'),
      road('market', 'public-lobby', {basis:'charted'}),
      road('market', 'unresolved-secret-id'),
    ]
    map.maps.region.tiles = [tile('port', 'River Port', 'known'), tile('ford', 'Stone Ford', 'known')]
    map.maps.region.roads = [road('port', 'ford', { basis: 'charted' })]
    map.maps.world.tiles = [tile('coast', 'Pearl Coast', 'visited'), tile('reach', 'North Reach', 'known')]
    map.maps.world.roads = [road('coast', 'reach')]

    const result = prepareSimulationContext(messages, state, map)
    expect(result.slice(0, -1)).toEqual(prepareSimulationContext(messages, state))
    expect(result).toHaveLength(3)
    expect(result[2].role).toBe('system')
    const content = result[2].content as string
    expect(content).toContain('Local:')
    expect(content).toContain('Region:')
    expect(content).toContain('World:')
    expect(content).toContain('"Market Square" (current)')
    expect(content).toContain('"East Quay" (visited)')
    expect(content).toContain('"Artisans &amp; &lt;Glass&gt;" (known, charted)')
    expect(content).toContain('"Market Square" ↔ "East Quay" (road)')
    expect(content).toContain('"Market Square" ↔ "Artisans &amp; &lt;Glass&gt;" (road, charted)')
    expect(content).toContain('"River Port" ↔ "Stone Ford" (road, charted)')
    expect(content).toContain('"Pearl Coast" ↔ "North Reach" (road)')
    expect(content).toContain('"Charted Lobby" (unexplored, charted, not player-known)')
    expect(content).toContain('"Market Square" ↔ "Charted Lobby" (road, charted, not player-known)')
    expect(content).toContain('not witnessed')
    expect(content).toContain('scene and navigation')
    expect(content).toContain('character knowledge or actions')
    for (const hidden of [
      'Council Vault', 'council-vault', 'Lost Shrine', 'Private Cellar', 'unresolved-secret-id',
      'Unseen Courier', 'hidden-pin-id', 'Nobody saw the delivery.', '0.1234', '0.9876',
      '-110', '115', 'Hidden dimensions', 'Secret map summary', 'Secret map feature',
      'Unverified location string', 'private-chat-id', 'Secret layer title',
    ]) expect(content).not.toContain(hidden)

    const intercepted = prepareSimulationInterceptorResult(messages, state, map)
    expect(intercepted).toEqual({
      compatible: true,
      reason: 'offloaded',
      output: {
        messages: result,
        breakdown: [
          { messageIndex: 1, name: 'LumiAtlas stored state context' },
          { messageIndex: 2, name: 'LumiAtlas committed map context' },
        ],
      },
    })
  })

  test('bounds a crowded map while keeping current places and nearby routes at every scale', () => {
    const map = emptyAtlasState('chat')
    for (const [scale, layer] of Object.entries(map.maps)) {
      layer.currentTileId = `${scale}-current`
      for (let i = 0; i < 80; i++) {
        layer.tiles.push(tile(`${scale}-${i}`, `Long label ${i} ${'&<>'.repeat(500)}`, 'known'))
        if (i > 0) layer.roads.push(road(`${scale}-${i - 1}`, `${scale}-${i}`))
      }
      layer.tiles.push(tile(`${scale}-next`, `${scale} plaza`, 'known'))
      layer.tiles.push(tile(`${scale}-current`, `${scale} station`, 'current'))
      layer.roads.push(road(`${scale}-current`, `${scale}-next`))
    }
    const before = JSON.stringify(map)
    const content = prepareSimulationContext(messages, state, map).at(-1)?.content as string
    expect(content.length).toBeLessThan(4000)
    expect(content).not.toContain('"Long label 79')
    for (const scale of ['local', 'region', 'world']) {
      expect(content).toContain(`"${scale} station" (current)`)
      expect(content).toContain(`"${scale} station" ↔ "${scale} plaza" (road)`)
    }
    expect(JSON.stringify(map)).toBe(before)
  })

  test('uses the remaining budget for inactive buildings without granting schematic knowledge', () => {
    const map = emptyAtlasState('chat')
    map.maps.local.tiles = [tile('market', 'Market Square', 'current')]
    map.chartedZones = [{
      ...map.maps.local, id: 'guild', name: 'Glassworkers Guild', currentTileId: 'lobby',
      tiles: [
        tile('lobby', 'Public Lobby', 'current'),
        tile('hall', 'Workshop Hall', 'unexplored', { basis: 'charted' }),
        tile('court', 'Working Court', 'known'),
        tile('security', 'Security Office', 'locked', { basis: 'charted' }),
        tile('shadow', 'Shadow Passage', 'rumored', { basis: 'charted' }),
        tile('attic', 'Uncharted Attic', 'unexplored'),
      ],
      roads: [
        road('lobby', 'hall', { kind: 'door', basis: 'charted', label: 'Secret road label' }),
        road('hall', 'court', { kind: 'door' }),
        road('hall', 'security'), road('lobby', 'shadow'), road('lobby', 'attic'),
      ],
    }, {
      ...map.maps.local, id: 'private-zone', name: 'Secret hideout',
      tiles: [tile('door', 'Locked Entrance', 'locked')],
    }, ...Array.from({ length: 18 }, (_, i) => ({
      ...map.maps.local, id: `extra-${i}`, name: `Building ${i} — ${'&<>'.repeat(30)}`,
      tiles: [tile('court', `Court ${i}`, 'unexplored', { basis: 'charted' })],
    }))]

    const result = prepareSimulationContext(messages, state, map)
    expect(result).toHaveLength(3)
    const content = result[2].content as string
    expect(content.length).toBeLessThan(4000)
    expect(content).toContain('Local: "Market Square" (current)')
    const inactive = content.slice(content.indexOf('Inactive zones'))
    expect(inactive).toContain('Glassworkers Guild')
    expect(inactive).toContain('"Public Lobby" (visited)')
    expect(inactive).toContain('"Workshop Hall" (unexplored, charted, not player-known)')
    expect(inactive).toContain('"Public Lobby" ↔ "Workshop Hall" (door, charted, not player-known)')
    expect(inactive).toContain('"Workshop Hall" ↔ "Working Court" (door, not player-known)')
    expect(inactive).toContain('"Court 0" (unexplored, charted, not player-known)')
    for (const hidden of ['Security Office', 'Shadow Passage', 'Uncharted Attic', 'Secret hideout', 'Secret road label', 'Building 17']) {
      expect(content).not.toContain(hidden)
    }
  })

  test('leaves offload unchanged without any eligible map reference', () => {
    const empty = emptyAtlasState('chat')
    const ineligible = emptyAtlasState('chat')
    ineligible.maps.local.tiles = [tile('hidden', 'Hidden Cellar', 'locked')]
    ineligible.chartedZones = [{ ...ineligible.maps.local, id: 'inactive', tiles: [tile('inactive', 'Inactive Court', 'unexplored')] }]
    const stale = emptyAtlasState('chat')
    stale.stale = true
    stale.maps.local.tiles = [tile('stale', 'Discarded Branch Place', 'current')]

    const expected = prepareSimulationContext(messages, state)
    const intercepted = prepareSimulationInterceptorResult(messages, state)
    expect(intercepted).toEqual({
      compatible: true,
      reason: 'offloaded',
      output: { messages: expected, breakdown: [{ messageIndex: 1, name: 'LumiAtlas stored state context' }] },
    })
    for (const map of [empty, ineligible, stale]) {
      expect(prepareSimulationContext(messages, state, map)).toEqual(expected)
      expect(prepareSimulationInterceptorResult(messages, state, map)).toEqual(intercepted)
    }
  })

  test('does not inject a map when canonical state is absent or the legacy guard vetoes offload', () => {
    const map = emptyAtlasState('chat')
    map.maps.local.tiles = [tile('market', 'Market Square', 'current')]
    const noState = { sections: {} }
    const blocked = [{ role: 'system' as const, content: 'You must output <internal_states> at the end.' }, ...messages]

    expect(prepareSimulationContext(messages, noState, map)).toBe(messages)
    expect(prepareSimulationContext(blocked, state, map)).toBe(blocked)
    const missing = prepareSimulationInterceptorResult(messages, noState, map)
    expect(missing).toEqual({ output: messages, compatible: false, reason: 'no-state' })
    expect(missing.output).toBe(messages)
    const vetoed = prepareSimulationInterceptorResult(blocked, state, map)
    expect(vetoed).toEqual({ output: blocked, compatible: false, reason: 'unresolved-instructions' })
    expect(vetoed.output).toBe(blocked)
  })
})
