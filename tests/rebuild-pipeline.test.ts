import { expect, test } from 'bun:test'
import { applyAnalyzeMap } from '../src/analyze-map.js'
import { applyAnalyzeState } from '../src/analyze-state.js'
import { emptyAtlasState } from '../src/geometry.js'
import { runRebuildPipeline } from '../src/rebuild-pipeline.js'

type Options = Parameters<typeof runRebuildPipeline>[0]
type Checkpoint = Parameters<Options['save']>[0]
const patch = (statePatch = {}, mapPatch = {}) => JSON.stringify({ statePatch, mapPatch })
const stages = ['personal', 'simulation', 'map']
const blank = () => ({ state: { sections: {} }, map: {...emptyAtlasState('rebuild-test'), updatedAt: '2026-01-01T00:00:00.000Z'} })

function staged(outputs: readonly (string | Error)[], options: Partial<Options> = {}) {
  const calls: { id: string; prompt: string; tokens: number }[] = []
  const journal: Checkpoint[] = []
  const result = runRebuildPipeline({
    key: 'branch', seed: blank(), saved: null, messages: [], background: '',
    prepare: (base, proposal) => ({
      state: applyAnalyzeState(base.state, proposal.statePatch),
      map: applyAnalyzeMap(base.map, proposal.mapPatch),
    }),
    generate: async (system, prompt, tokens) => {
      const id = system.split('\n')[0].replace('LumiAtlas Rebuild step: ', '')
      const reply = outputs[calls.length]
      calls.push({ id, prompt, tokens })
      if (reply instanceof Error) throw reply
      if (reply === undefined) throw new Error(`Unexpected generation for ${id}`)
      return reply
    },
    save: async checkpoint => { journal.push(checkpoint) },
    progress: () => {}, check: () => {}, shouldRetry: () => false,
    ...options,
  })
  return { result, calls, journal }
}

const location = { locations: { loc_rend: { dock: { name: 'North Dock' } } } }
const invalidLocation = { locations: [{ id: 'dock', type: 'unsupported', name: 'North Dock' }] }
const region = { region: { currentTileId: 'dock', tiles: [{ id: 'dock', name: 'North Dock', x: 0 }] } }
const invalidRegion = { region: { roads: [{ from: 'dock', to: 'missing' }] } }

test('three groups receive every message and all lore, with validated names and anchors for the map', async () => {
  const background = 'Opening lore ' + 'l'.repeat(52000) + ' end lore.'
  const opening = 'First scene ' + 'x'.repeat(20000) + ' end scene.'
  const run = staged([
    patch({ entity_state: { Inez: { private: 'Personal-only secret' } } }),
    patch({ ...location, offscreen_agendas: { Ben: { loc: 'Simulated: Outer Quay', agenda: 'Now: Copy the shipping log.\nNext: Compare entries after sunset.', why: 'Now: Preserve the original tallies.\nNext: Check for a duplicate manifest.' } } }),
    patch({}, region),
  ], { messages: [{ role: 'user', content: opening }, { role: 'assistant', content: 'Closing scene.' }], background })
  const result = await run.result
  expect(run.calls.map(c => c.id)).toEqual(stages)
  expect(run.journal.map(j => j.steps.map(s => s.id))).toEqual([stages.slice(0, 1), stages.slice(0, 2), stages])
  for (const call of run.calls) {
    expect(call.tokens).toBeGreaterThanOrEqual(16000)
    expect(call.prompt).toContain(background)
    expect(call.prompt).toContain(opening)
    expect(call.prompt.indexOf('Closing scene.')).toBeGreaterThan(call.prompt.indexOf(opening))
  }
  expect(run.calls[1].prompt).toContain('current private GM position')
  expect(run.calls[1].prompt).toMatch(/Now: .+\\nNext: /)
  expect(run.calls[2].prompt).toContain('simulated for a GM-authored position')
  expect(run.calls[1].prompt).toContain('Inez')
  for (const anchor of ['Inez', 'Ben', 'Outer Quay', 'dock', 'North Dock']) expect(run.calls[2].prompt).toContain(anchor)
  for (const secret of ['Personal-only secret', 'Copy the shipping log', 'duplicate manifest']) expect(run.calls[2].prompt).not.toContain(secret)
  expect(result.map.maps.region.currentTileId).toBe('dock')
})

test('staged Rebuild keeps off-screen prose as separate simulation-only reference', async () => {
  const note = 'Iona — counting crates at North Pier to reconcile the tally.'
  const offscreen_agendas = `<state:offscreen_agendas>${note}</state:offscreen_agendas>`
  const seed = {...blank(),state:{sections:{offscreen_agendas}}}
  const run = staged([patch(),patch({offscreen_agendas:{Iona:{loc:'North Pier',agenda:'Counting crates',why:'Reconcile the tally'}}}),patch()], {seed})
  const result = await run.result
  expect(run.calls.map(c => c.id)).toEqual(stages)
  expect(run.calls[0].prompt).not.toContain(note)
  expect(run.calls[1].prompt).toContain(`Read-only legacy off-screen notes (do not echo): ${JSON.stringify([note])}`)
  expect(run.calls[1].prompt).not.toContain('Incomplete off-screen records')
  expect(run.calls[2].prompt).toContain('"offscreen":[{"name":"Iona","loc":"North Pier"}]')
  expect(run.calls[2].prompt).not.toContain(note)
  expect(result.state.sections.offscreen_agendas).toContain(`${note}<ent_off><name>Iona</name>`)
})

const ledgerStage = {
  source: 'Established Ledger source', prompt: 'Return the Ledger receipt',
  apply: (draft: Options['seed'], raw: string) => {
    if (raw !== 'receipt' || !draft.map.maps.region.tiles.length) throw new Error('Invalid Ledger receipt')
    return {...draft, state: {...draft.state, ledger: raw}}
  },
}

test('the optional fourth stage applies its own contract after the map and replays on the same branch', async () => {
  const run = staged([patch(), patch(), patch({}, region), 'receipt'], {ledgerStage, background: 'Full lore'})
  expect((await run.result).state.ledger).toBe('receipt')
  expect(run.calls.map(c => c.id)).toEqual([...stages, 'ledger'])
  expect(run.calls[3].prompt).toContain(ledgerStage.prompt)
  expect(run.calls[3].prompt).toContain(ledgerStage.source)
  expect(run.calls[3].prompt).not.toContain('Full lore')
  for (const c of run.calls.slice(0, 3)) expect(c.prompt).not.toContain(ledgerStage.source)
  const saved = run.journal.at(-1)
  const replay = staged([], {saved, ledgerStage})
  expect(await replay.result).toEqual(await run.result)
  expect(replay.calls).toHaveLength(0)
  const branch = staged([patch(), patch(), patch()], {saved, key: 'other branch'})
  expect((await branch.result).map.maps.region.tiles).toHaveLength(0)
  expect(branch.calls.map(c => c.id)).toEqual(stages)
})

test.each([{ledgerStage}, {allowRetry: false}])('reserved calls are unavailable for a correction', async options => {
  const run = staged([patch(), patch(invalidLocation)], options)
  await expect(run.result).rejects.toThrow(/simulation:.*Invalid locations/)
  expect(run.calls.map(c => c.id)).toEqual(['personal', 'simulation'])
  expect(run.journal.at(-1)?.steps.map(s => s.id)).toEqual(['personal'])
})

test('repairing a location retains valid interviews for newly arrived NPCs', async () => {
  const simulation = {thoughts:{Ada:{tQ1:'Stay'}}, onscreen:{Ada:{move:'Wait'}}, ...invalidLocation}
  const run = staged([patch(), patch(simulation), patch(location), patch()])
  expect((await run.result).state.sections.thoughts).toContain('Stay')
  expect(run.calls.map(call => call.id)).toEqual(['personal','simulation','simulation','map'])
})

test('generation and validation share a single retry across all stages', async () => {
  const run = staged([new Error('Incomplete'), patch(), patch(invalidLocation)], {shouldRetry: () => true})
  await expect(run.result).rejects.toThrow(/simulation:.*Invalid locations/)
  expect(run.calls.map(c => c.id)).toEqual(['personal', 'personal', 'simulation'])
})

test('oversized input reports how to use the full source and does not fan out', async () => {
  const run = staged([new Error('context_length_exceeded')], {shouldRetry: () => true})
  await expect(run.result).rejects.toThrow(/larger context window/i)
  expect(run.calls).toHaveLength(1)
})

test('a section repair retains valid siblings from the rejected response and journals the complete group', async () => {
  const first = patch({ ...invalidLocation, world: {time:'Dusk'}, onscreen: {Ada: {move:'Wait'}} })
  const run = staged([patch(), first, patch(location), patch()])
  const result = await run.result
  expect(result.state.sections.world).toContain('<time>Dusk</time>')
  expect(result.state.sections.onscreen).toContain('Ada')
  expect(result.state.sections.locations).toContain('<name>North Dock</name>')
  expect(run.calls[2].prompt).toContain('Invalid locations[0].type')
  const replay = staged([], {saved: run.journal.at(-1)})
  expect(await replay.result).toEqual(result)
})

test.each([
  {name:'omitted', reply:patch()},
  {name:'normalizes to no content', reply:patch({locations:[{id:'dock',features:[]}]})},
  {name:'unchanged', reply:patch(location)},
])('a populated invalid scope cannot be repaired by $name output', async ({reply}) => {
  const seed = {...blank(), state: applyAnalyzeState({sections:{}}, location)}
  const first = JSON.stringify({statePatch: invalidLocation})
  const run = staged([patch(), first, reply], {seed})
  await expect(run.result).rejects.toThrow(/Correction.*statePatch\.locations/)
  expect(run.journal).toHaveLength(1)
})

test.each([
  {name:'omits the scale', repair: {}},
  {name:'repeats the focus', repair:{ region: {currentTileId:'dock'} }},
  {name:'changes only a label', repair:{ region: {tiles:[{id:'dock',name:'Renamed'}]} }},
])('a malformed envelope cannot lose geometry through a repair that $name', async ({repair}) => {
  const seed = {...blank(), map: applyAnalyzeMap(blank().map, region)}
  const run = staged([patch(), patch(), patch([], invalidRegion), patch({}, repair)], {seed})
  await expect(run.result).rejects.toThrow(/Correction.*mapPatch\.region/)
  expect(run.journal.at(-1)?.steps.map(s => s.id)).toEqual(['personal','simulation'])
})

const home = {id:'home',name:'Home',tiles:[{id:'entry',name:'Entry'}]}
test.each([{zones:[]}, {zones:[{...home, id:'elsewhere'}]}])('a correction must reconstruct the rejected inactive plan', async ({zones}) => {
  const invalid = patch({}, {localZones:[{...home, tiles:[...home.tiles, {id:'hall',name:'Hall'}]}]})
  const run = staged([patch(), patch(), invalid, patch({}, {localZones: zones})])
  await expect(run.result).rejects.toThrow(/Correction.*mapPatch\.localZones/)
  expect(run.journal).toHaveLength(2)
})

test('map repair may change geometry and retain an already validated inactive plan', async () => {
  const seed = {...blank(), map: applyAnalyzeMap(blank().map, region)}
  const run = staged([patch(), patch(), patch({}, {...invalidRegion, localZones:[home]}),
    patch({}, {region:{tiles:[{id:'dock', x:10}]}})], {seed})
  const result = await run.result
  expect(result.map.maps.region.tiles[0].x).toBe(10)
  expect(result.map.chartedZones?.map(z => z.id)).toEqual(['home'])
})

test('corrupted checkpoint invalidates its whole suffix, preserving the validated prefix', async () => {
  const saved = {key:'branch', steps:[
    {id:'personal',output:patch({entityMem:{Ada:['Remembered']}})},
    {id:'simulation',output:patch(invalidLocation)}, {id:'map',output:patch({},region)},
  ]}
  const run = staged([patch(location), patch()], {saved})
  const result = await run.result
  expect(run.calls.map(c => c.id)).toEqual(['simulation','map'])
  expect(result.state.sections.entityMem).toContain('Remembered')
  expect(result.map.maps.region.tiles).toHaveLength(0)
})

test('all 18 sections survive a grouped rebuild with over 75k characters and no extra calls', async () => {
  const body = 'Established detail. '.repeat(1900)
  const personal = { entity_state:{Ada:{persona:body}}, entityMem:{Ada:['Ferry crossing']},
    dam:{'Ada→Ben':{intent:'Help'}}, pair:{'Ada↔Ben':{mode:'WARM'}}, inv:{items:{compass:{name:'Compass'}}} }
  const simulation = { thoughts:{Ada:{tQ1:'Return'}, Ben:{tQ1:'Absent'}, Sam:{tQ1:'Player secret'}}, world:{loc:'Wharf'}, onscreen:{Ada:{move:'Wait'}, Sam:{move:'Stay'}}, offscreen_agendas:{Ben:{loc:'Bank',agenda:'Now: Check the river gauge.\nNext: Signal when the water falls.',why:'Now: The reach was flooded yesterday.\nNext: The ferryman needs a safe crossing.'}}, ...location,
    reputation:{Guild:{standing:'Trusted'}}, tracks:{main:'Return'}, arc:{info:'Cross'}, leads:{active_leads:{append:['Visit port']}},
    chekhov:{chamber:{append:['Letter']}}, story_notes:{threads:body}, notebook:{ent:{append:['Tide out']}}, vent:{vent:'Wait'} }
  const run = staged([patch(personal), patch(simulation), patch({}, {...region, localZones:[home]})], {playerName:'Sam'})
  const result = await run.result
  expect(Object.keys(result.state.sections).sort()).toEqual([...Object.keys(personal), ...Object.keys(simulation)].sort())
  expect(result.state.sections.thoughts).toContain('Return')
  expect(result.state.sections.thoughts).not.toContain('Absent')
  expect(result.state.sections.thoughts).not.toContain('Player secret')
  expect(result.chars).toBeGreaterThan(75000)
  expect(run.calls.map(c => c.id)).toEqual(stages)
})

test.each([
  {stage:'personal', replies:[patch({onscreen:{Ada:{move:'Stay'}}})], key:'statePatch.onscreen'},
  {stage:'personal', replies:[patch({thoughts:{Ada:{tQ1:'Wait'}}})], key:'statePatch.thoughts'},
  {stage:'map', replies:[patch(), patch(), patch({world:{loc:'Wharf'}})], key:'statePatch.world'},
  {stage:'personal', replies:[JSON.stringify({statePatch:{},mapPatch:{},ledger:'reveal'})], key:'ledger'},
])('$stage rejects writes outside its scope ($key)', async ({replies, key}) => {
  await expect(staged(replies, {allowRetry:false}).result).rejects.toThrow(key)
})

test('a no-op geometry patch in a rejected envelope is not a validated sibling', async () => {
  const seed = {...blank(), map: applyAnalyzeMap(blank().map, region)}
  const run = staged([patch(), patch(), patch([], {region:{currentTileId:'dock'}}), patch()], {seed})
  await expect(run.result).rejects.toThrow(/Correction.*mapPatch\.region/)
})

test('size limit applies to Ledger before its custom validator or journal', async () => {
  const run = staged([patch(), patch(), patch({}, region), 'x'.repeat(1_000_000)], {ledgerStage})
  await expect(run.result).rejects.toThrow(/ledger:.*exceeds/i)
  expect(run.calls).toHaveLength(4)
  expect(run.journal.at(-1)?.steps.map(s => s.id)).toEqual(stages)
})

test('a source change during the private journal write aborts before the next stage', async () => {
  let stale = false
  const run = staged([patch()], {save:async () => { stale = true }, check:() => { if (stale) throw new Error('Branch changed') }})
  await expect(run.result).rejects.toThrow('Branch changed')
  expect(run.calls).toHaveLength(1)
})

test('a combined map cannot consume a newly proposed inactive plan as its active local layer', async () => {
  const run = staged([patch(), patch(), patch({}, {localZones:[home], local:{id:'home', currentTileId:'entry'}})], {allowRetry:false})
  await expect(run.result).rejects.toThrow(/mapPatch\.localZones/)
  expect(run.journal).toHaveLength(2)
})
