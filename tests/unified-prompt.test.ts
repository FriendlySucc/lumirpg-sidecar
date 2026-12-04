import { expect, test } from 'bun:test'
import { buildRebuildPrompt, extractUnifiedDelta } from '../src/unified-prompt.js'
import { ANALYZE_SYSTEM_PROMPT, EDIT_SYSTEM_PROMPT, prepareAnalyze, prepareAtlasEdit } from '../src/analyze-turn.js'
import { emptyAtlasState } from '../src/geometry.js'

test('the heavy seed prompt includes the initializer, saved legacy seed and all map scales', () => {
  const state = { sections: { world: '<state:world><time>noon</time></state:world>' } }
  const prompt = buildRebuildPrompt([{role:'user',content:'Hello'},{role:'assistant',content:'Hi'}], emptyAtlasState('c1'), state)
  expect(prompt).toContain('<state:world><time>noon</time></state:world>')
  expect(prompt).toContain('Hello')
  expect(prompt).toContain('statePatch')
  expect(prompt).toContain('mapPatch')
  expect(prompt).toContain('reputation')
  expect(prompt).toContain('DO NOT remove')
  expect(prompt).toContain('INITIALIZATION PASS')
  expect(prompt).toContain('INITIALIZATION REQUIRED for empty map layer(s): local, region, world')
  expect(prompt).toContain('do not pad any layer')
  expect(prompt).toContain('Close each tiles or roads array with ]')
})

test('buildRebuildPrompt includes player persona name and message speaker labels', () => {
  const state = { sections: { world: '<state:world><time>noon</time></state:world>' } }
  const prompt = buildRebuildPrompt(
    [{ role: 'user', name: 'Kris Lyons', content: 'I check the fountain.' }],
    emptyAtlasState('c1'),
    state,
    'Kris Lyons',
  )
  expect(prompt).toContain('Player character name: "Kris Lyons"')
  expect(prompt).toContain('[1 USER (Kris Lyons)]')
})

test('Analyze and compact seed authorize private GM placement and actionable scalar agendas', () => {
  const seed = buildRebuildPrompt([], emptyAtlasState('gm'), {sections:{}})
  for (const prompt of [seed, ANALYZE_SYSTEM_PROMPT]) {
    expect(prompt).toContain('current private GM position')
    expect(prompt).toMatch(/Now: .+\\nNext: /)
    expect(prompt).toContain('why')
    expect(prompt).toContain('last_known')
  }
  expect(ANALYZE_SYSTEM_PROMPT).toMatch(/repair incomplete legacy rows/i)
  expect(EDIT_SYSTEM_PROMPT).toContain('narrator-only')
})

test('ordinary Analyze identifies the exact legacy row and missing fields', () => {
  const state = {sections:{offscreen_agendas:'<state:offscreen_agendas><ent_off><name>Iona</name><loc>Pier</loc></ent_off></state:offscreen_agendas>'}}
  const {prompt} = prepareAnalyze([], emptyAtlasState('gm'), state)
  expect(JSON.parse(prompt).backfill).toEqual([expect.stringMatching(/Iona: agenda.*why/)])
})

test('direct edit receives off-screen notes as read-only data, not a row to patch', () => {
  const note = 'Iona counts crates at North Pier.'
  const state = {sections:{offscreen_agendas:`<state:offscreen_agendas>${note}</state:offscreen_agendas>`}}
  const {prompt} = prepareAtlasEdit('Correct the time.', emptyAtlasState('gm'), state)
  const {atlas} = JSON.parse(prompt)
  expect(atlas.state.offscreen_agendas).toEqual({})
  expect(atlas.legacyOffscreenNotes).toEqual([note])
  expect(EDIT_SYSTEM_PROMPT).toMatch(/legacy off-screen notes are read-only/i)
})

test('compact Rebuild separates direct legacy notes from the structured off-screen state reference', () => {
  const note = 'Iona counts crates & checks the manifest.'
  const row = '<ent_off><name>Iona</name><loc>North Pier</loc></ent_off>'
  const offscreen_agendas = `<state:offscreen_agendas>Iona counts crates &amp; checks the manifest.${row}</state:offscreen_agendas>`
  const state = {sections:{offscreen_agendas},envelope:`<internal_states>${offscreen_agendas}</internal_states>`}
  const prompt = buildRebuildPrompt([], emptyAtlasState('gm'), state)
  expect(prompt).toContain(`Read-only legacy off-screen notes (do not echo): ${JSON.stringify([note])}`)
  expect(prompt).toContain(`<state:offscreen_agendas>${row}</state:offscreen_agendas>`)
  expect(prompt).not.toContain('crates &amp; checks')
  expect(prompt).toMatch(/Incomplete off-screen records to finish: .*Iona: agenda.*why/)
})

test('missing or malformed unified update is rejected and empty patches are accepted', () => {
  expect(extractUnifiedDelta('```json\n{"statePatch":{},"mapPatch":{}}\n```')).toEqual({statePatch:{},mapPatch:{}})
  expect(() => extractUnifiedDelta('{"surprise":true}')).toThrow()
  expect(() => extractUnifiedDelta('{"statePatch":null,"mapPatch":[]}')).toThrow()
})
