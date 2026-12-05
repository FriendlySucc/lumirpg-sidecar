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

test('sends a bounded play brief from a large save without dumping the archive', () => {
  const state = { sections: {
    world: '<state:world><loc>Market</loc><time>Dusk</time><ct>29</ct><obstacles>Toll gate closed</obstacles><audio>Harbor bells</audio></state:world>',
    arc: '<state:arc><info>Break the ferry monopoly</info><phase>sho</phase><next>If the clerk opens the booth, Ada demands the log.</next><ten>PRIVATE TURN</ten><ketsu>PRIVATE END</ketsu></state:arc>',
    chekhov: '<state:chekhov><chamber><bullet>Unrelated distant artifact</bullet><bullet>Ferry seal | check against the log when available</bullet></chamber><locked><bullet>LOCKED CLUE</bullet></locked><fired><bullet>SPENT CLUE</bullet></fired></state:chekhov>',
    leads: '<state:leads><active_leads><lead>Ask Ada for the ferry log</lead></active_leads><resolved_leads><lead>OLD LEAD</lead></resolved_leads></state:leads>',
    onscreen: '<state:onscreen><ent_on><name>Ada</name><agenda>Get the log</agenda></ent_on></state:onscreen>',
    entity_state: `<state:entity_state><ent_col><name>Ada</name><fontColor>#abcdef</fontColor><voice>Clipped</voice></ent_col>${Array.from({length:80}, (_, i) => `<ent_col><name>Archived NPC ${i}</name><private>${'Archived secret. '.repeat(30)}</private></ent_col>`).join('')}</state:entity_state>`,
    offscreen_agendas: '<state:offscreen_agendas><ent_off><name>Clerk</name><loc>Ferry booth</loc><agenda>Wait for the ferry</agenda><why>Keep the log dry</why></ent_off><ent_off><name>Faraway NPC</name><agenda>Eat pears</agenda></ent_off></state:offscreen_agendas>',
    inv: '<state:inv><status>Left leg: sprained</status><wallet><balance><currency>Crowns</currency><amount>0</amount></balance></wallet></state:inv>',
    notebook: `<state:notebook><!-- legacy annotation --><ent>${'ARCHIVE '.repeat(800)}</ent></state:notebook>`,
  } }
  const input = [{role:'user' as const,__isChatHistory:true,content:'Ada looks for the clerk and the ferry seal.'}]
  const before = JSON.stringify(state)
  const result = prepareSimulationContext(input,state)
  expect(result).toHaveLength(2)
  const text = result[1].content as string
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2400)
  for (const useful of ['Market','Dusk','29','Toll gate closed','Harbor bells','If the clerk opens','Ferry seal','Ask Ada','Get the log','#abcdef','Clipped','Wait for the ferry','Keep the log dry','Left leg: sprained']) expect(text).toContain(useful)
  for (const excluded of ['PRIVATE TURN','PRIVATE END','LOCKED CLUE','SPENT CLUE','OLD LEAD','ARCHIVE','Archived NPC','Faraway NPC','&lt;state:']) expect(text).not.toContain(excluded)
  expect(result[0]).toBe(input[0])
  expect(JSON.stringify(state)).toBe(before)
})

test('keeps a paused arc private and prefers a matching setup over newer unrelated ones', () => {
  const state = {sections:{
    arc:'<state:arc><phase>hold</phase><info>Paused campaign</info><next>Deferred action</next></state:arc>',
    chekhov:'<state:chekhov><chamber><bullet>Ferry seal | compare it to the manifest</bullet><bullet>Portrait | reopen the manor</bullet><bullet>Thimble | return it to the tailor</bullet></chamber></state:chekhov>',
  }}
  const result = prepareSimulationContext([{role:'user',__isChatHistory:true,content:'I bring the ferry seal to the harbor.'}],state)
  const brief = result.at(-1)?.content as string
  expect(brief).toContain('Ferry seal')
  expect(brief).not.toMatch(/Paused campaign|Deferred action|Portrait|Thimble/)
})

test('an ambiguous archival row cannot veto the scene brief', () => {
  const result = prepareSimulationContext(messages, {sections:{
    ...state.sections,
    locations:'<state:locations><loc_rend><id>x</id><name>Archive one</name></loc_rend><loc_rend><id>x</id><name>Archive two</name></loc_rend></state:locations>',
  }})
  expect(result).toHaveLength(2)
  expect(result[1].content).toContain('loc: "Market"')
})

describe('canonical state hand-off to RP', () => {
  test('injects read-only canonical state into clean RP-only prompts without a template', () => {
    const messages = [{ role: 'user' as const, content: 'Continue the story.' }]
    const result = prepareSimulationContext(messages, {
      sections: {
        world: '<state:world><loc>Market</loc></state:world>',
        onscreen: '<state:onscreen><ent_on><name>Casey</name><agenda>Working</agenda></ent_on></state:onscreen>',
      },
    })
    expect(result.length).toBe(2)
    expect(result[0]).toBe(messages[0])
    expect(result[1].role).toBe('system')
    expect(result[1].content).toContain('<lumiatlas_reference_data>')
    expect(result[1].content).toContain('loc: "Market"')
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

test('maps spend at most 720 bytes on the active scene, not the map browser', () => {
  const map = emptyAtlasState('chat')
  map.maps.local.currentTileId = 'quay'
  map.maps.local.tiles = [tile('quay','East Quay','current'),tile('ferry','Ferry Platform','unexplored',{basis:'charted'}),tile('distant','FARAWAY SITE','visited'),tile('vault','LOCKED SITE','locked')]
  map.maps.local.roads = [road('quay','ferry',{basis:'charted'}),road('quay','vault')]
  map.maps.region.tiles = [tile('bank','REMOTE BANK','known')]
  map.chartedZones = [{...map.maps.local,id:'inactive',tiles:[tile('inactive','ARCHIVED SITE','known')]}]
  const content = prepareSimulationContext(messages,state,map).at(-1)?.content as string
  expect(Buffer.byteLength(content)).toBeLessThanOrEqual(720)
  for (const required of ['East Quay','Ferry Platform','charted','not player-known']) expect(content).toContain(required)
  for (const excluded of ['FARAWAY SITE','LOCKED SITE','REMOTE BANK','ARCHIVED SITE']) expect(content).not.toContain(excluded)
})

describe('committed map hand-off to RP', () => {
  test('uses the nearest active map only and keeps private details out', () => {
    const map = emptyAtlasState('private-chat-id')
    const local = map.maps.local
    local.currentTileId = 'vault' // Focus does not override discovery status.
    local.tiles = [tile('market','Market Square','current',{pins:[{id:'secret-pin',name:'Unseen Courier',x:0.1234,y:0.9876}]}),
      tile('quay','East Quay','visited'),tile('workshops','Artisans & <Glass>','known',{basis:'charted'}),
      tile('vault','Council Vault','locked'),tile('shrine','Lost Shrine','rumored'),tile('cellar','Private Cellar','unexplored')]
    local.roads = ['quay','workshops','vault','shrine','cellar'].map(id => road('market',id))
    map.maps.region.tiles = [tile('port','River Port','current'),tile('ford','Stone Ford','known')]
    map.maps.region.roads = [road('port','ford')]
    const result = prepareSimulationContext(messages,state,map)
    expect(result.slice(0,-1)).toEqual(prepareSimulationContext(messages,state))
    const content = result.at(-1)?.content as string
    expect(content).toContain('Here: "Market Square"')
    expect(content).toContain('"East Quay" (road)')
    expect(content).toContain('"Artisans & \\u003cGlass\\u003e" (road, charted)')
    for (const hidden of ['Council Vault','Lost Shrine','Private Cellar','River Port','Unseen Courier','0.1234','-110','Secret map summary','private-chat-id']) {
      expect(content).not.toContain(hidden)
    }
    expect(prepareSimulationInterceptorResult(messages,state,map)).toEqual({compatible:true,reason:'offloaded',output:{messages:result,breakdown:[
      {messageIndex:1,name:'LumiAtlas scene brief'}, {messageIndex:2,name:'LumiAtlas nearby routes'},
    ]}})
    local.roads = []
    expect(prepareSimulationContext(messages,state,map).at(-1)?.content).toContain('River Port')
  })

  test('bounds a crowded UTF-8 map and skips ambiguous or oversize endpoints', () => {
    const map = emptyAtlasState('chat')
    const layer = map.maps.local
    layer.tiles = [tile('here','Central Station','current'),tile('dupe','First duplicate','known'),tile('dupe','Second duplicate','known'),
      tile('huge','🛤️'.repeat(80),'known'), ...Array.from({length:80}, (_,i)=>tile(`exit-${i}`,`出口 ${i} ${'霧'.repeat(24)}`,'known'))]
    layer.roads = layer.tiles.slice(1).map(t=>road('here',t.id))
    const before = JSON.stringify(map)
    const content = prepareSimulationContext(messages,state,map).at(-1)?.content as string
    expect(Buffer.byteLength(content)).toBeLessThanOrEqual(720)
    expect(content).toContain('出口 0')
    expect(content).not.toMatch(/出口 3|duplicate|🛤️/)
    expect(JSON.stringify(map)).toBe(before)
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
      output: { messages: expected, breakdown: [{ messageIndex: 1, name: 'LumiAtlas scene brief' }] },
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
