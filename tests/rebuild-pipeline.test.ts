import { expect, test } from 'bun:test'
import { applyAnalyzeMap } from '../src/analyze-map.js'
import { applyAnalyzeState } from '../src/analyze-state.js'
import { emptyAtlasState } from '../src/geometry.js'
import { runRebuildPipeline, type Reconstruction } from '../src/rebuild-pipeline.js'

const blankLocations = '<state:locations></state:locations>'
const invalidLocation = { locations: [{ id: 'dock', type: 'unsupported', name: 'North Dock' }] }
const repairedLocation = { locations: { loc_rend: { dock: { name: 'North Dock' } } } }
const patch = (statePatch = {}, mapPatch = {}) => JSON.stringify({ statePatch, mapPatch })

function staged(stage: string, outputs: readonly string[], seed: Reconstruction = {
  state: { sections: { locations: blankLocations } }, map: emptyAtlasState('rebuild-test'),
}) {
  const prompts: string[] = []
  const journal: string[] = []
  const result = runRebuildPipeline({
    key: 'rebuild-test', seed, saved: null, messages: [], background: '',
    prepare: (base, proposal) => ({
      state: applyAnalyzeState(base.state, proposal.statePatch),
      map: applyAnalyzeMap(base.map, proposal.mapPatch),
    }),
    generate: async (system, prompt) => {
      const id = system.split('\n')[0].replace('LumiAtlas Rebuild step: ', '')
      if (id === stage) {
        const output = outputs[prompts.length]
        prompts.push(prompt)
        if (output === undefined) throw new Error(`Unexpected generation for ${id}`)
        return output
      }
      if (id === 'state:world-inventory') return patch({ world: { time: 'Dusk' } })
      if (id === 'plans') return '{"sites":[]}'
      return patch()
    },
    save: async checkpoint => { journal.push(checkpoint.steps.at(-1)!.id) },
    progress: () => {}, check: () => {}, shouldRetry: () => false,
  })
  return { result, prompts, journal }
}

test('staged retry rejects Locations that validate to an empty no-op after invalid Locations', async () => {
  const run = staged('state:locations', [patch(invalidLocation), patch({ locations: [{ id: 'dock', features: [] }] })])

  await expect(run.result).rejects.toThrow(/state:locations: Correction.*statePatch\.locations/)
  expect(run.prompts).toHaveLength(2)
  expect(run.prompts[1]).toContain('Invalid locations[0].type')
  expect(run.journal).toContain('state:world-inventory')
  expect(run.journal).not.toContain('state:locations')
})

test('staged retry can repair a rejected location while keeping earlier validated state', async () => {
  const run = staged('state:locations', [patch(invalidLocation), patch(repairedLocation)])

  const result = await run.result
  expect(run.prompts).toHaveLength(2)
  expect(run.prompts[1]).toContain('Invalid locations[0].type')
  expect(run.journal.filter(id => id === 'state:locations')).toEqual(['state:locations'])
  expect(result.state.sections.locations).toContain('<id>dock</id><name>North Dock</name>')
  expect(result.state.sections.world).toContain('<time>Dusk</time>')
})

test('staged retry cannot count an unchanged populated Locations section as a repair', async () => {
  const seed = {
    state: applyAnalyzeState({ sections: {} }, repairedLocation), map: emptyAtlasState('rebuild-test'),
  }
  const run = staged('state:locations', [patch(invalidLocation), patch(repairedLocation)], seed)

  await expect(run.result).rejects.toThrow('Correction left statePatch.locations empty or unchanged')
  expect(run.journal).not.toContain('state:locations')
})

const region = { region: { currentTileId: 'dock', tiles: [{ id: 'dock', name: 'North Dock', x: 0 }] } }
const invalidRegion = { region: { roads: [{ from: 'dock', to: 'missing' }] } }
const regionSeed = (): Reconstruction => ({
  state: { sections: {} }, map: applyAnalyzeMap(emptyAtlasState('rebuild-test'), region),
})

test.each([
  { name: 'repeats the current tile', correction: { currentTileId: 'dock' } },
  { name: 'changes labels but not geometry', correction: { name: 'Renamed region', tiles: [{ id: 'dock', name: 'Renamed dock' }] } },
])('staged map retry rejects a correction that $name', async ({ correction }) => {
  const run = staged('map:region', [patch({}, invalidRegion), patch({}, { region: correction })], regionSeed())

  await expect(run.result).rejects.toThrow(/map:region: Correction.*mapPatch\.region/)
  expect(run.prompts[1]).toContain('roads[0] (missing)')
  expect(run.journal).toContain('map:local')
  expect(run.journal).not.toContain('map:region')
})

test('staged map retry accepts a validated geometry change', async () => {
  const run = staged('map:region', [patch({}, invalidRegion), patch({}, { region: { tiles: [{ id: 'dock', x: 10 }] } })], regionSeed())

  const result = await run.result
  expect(run.prompts[1]).toContain('roads[0] (missing)')
  expect(result.map.maps.region.tiles[0]?.x).toBe(10)
  expect(run.journal.filter(id => id === 'map:region')).toEqual(['map:region'])
})

test.each([
  { defect: 'unknown key', stage: 'state:locations', first: patch({ ...invalidLocation, unknownSection: {} }),
    scope: 'statePatch.locations', diagnostic: 'Unknown state section: unknownSection' },
  { defect: 'missing mapPatch', stage: 'state:locations', first: JSON.stringify({ statePatch: invalidLocation }),
    scope: 'statePatch.locations', diagnostic: 'Invalid unified state/map response' },
  { defect: 'invalid statePatch', stage: 'map:region', first: patch([], invalidRegion),
    scope: 'mapPatch.region', diagnostic: 'Invalid unified state/map response' },
])('a malformed envelope ($defect) cannot drop the populated $scope from the retry', async ({ stage, first, scope, diagnostic }) => {
  const run = staged(stage, [first, patch()])

  await expect(run.result).rejects.toThrow(`Correction omitted ${scope}`)
  expect(run.prompts).toHaveLength(2)
  expect(run.prompts[1]).toContain(diagnostic)
  expect(run.prompts[1]).toContain(`Keep populated sections: ${scope}.`)
  expect(run.journal).not.toContain(stage)
})

test('malformed but parseable response can be corrected without keeping out-of-scope keys', async () => {
  const run = staged('state:locations', [patch(repairedLocation, { unmapped: { tiles: [{ id: 'dock' }] } }), patch(repairedLocation)])

  const result = await run.result
  expect(run.prompts[1]).toContain('Unknown map scale: unmapped')
  expect(run.prompts[1]).toContain('Keep populated sections: statePatch.locations.')
  expect(result.state.sections.locations).toContain('<name>North Dock</name>')
  expect(run.journal.filter(id => id === 'state:locations')).toEqual(['state:locations'])
})
