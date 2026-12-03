import { expect, test } from 'bun:test'
import { emptyAtlasState } from '../src/geometry.js'
import { buildRebuildPrompt, extractUnifiedDelta } from '../src/unified-prompt.js'
import { finishAnalyze, prepareAnalyze } from '../src/analyze-turn.js'
import { applyMapDelta } from '../src/map-delta.js'
import type { MapLayer } from '../src/types.js'

const room = {id:'lobby',name:'Lobby',x:0,y:0,w:15,h:15}
const hall = {id:'hall',name:'Second-floor landing',kind:'hallway',x:15,y:0,w:10,h:15,floor:2,status:'unexplored',basis:'charted'}
const home = {id:'apartment_building',name:'Apartment Building',tiles:[room,hall],roads:[{from:'lobby',to:'hall',kind:'stairs',basis:'charted'}]}
const state = {sections:{}}

test('Rebuild can return a stable, browsable building before anyone visits it', () => {
  const atlas = emptyAtlasState('fixture')
  const prompt = buildRebuildPrompt([], atlas, state)
  expect(prompt).toContain('Chart ahead')
  const parsed = extractUnifiedDelta(JSON.stringify({statePatch:{},mapPatch:{localZones:[home]}}))
  const next = applyMapDelta(atlas, parsed.mapPatch)
  expect(next.maps.local).toBe(atlas.maps.local)
  const [building] = next.chartedZones ?? []
  expect(building?.currentTileId).toBeNull()
  expect(building?.tiles.map(t => [t.id,t.floor,t.status])).toEqual([['lobby',0,'unexplored'],['hall',2,'unexplored']])
  expect(building?.tiles[1].basis).toBe('charted')
  expect(building?.roads).toMatchObject([{from:'lobby',to:'hall',basis:'charted'}])
})

test('Rebuild accepts a hyphenated local plan with named pins and unambiguous route aliases', () => {
  const atlas = emptyAtlasState('fixture')
  const plan = {id:'studio-interior',name:'Studio Interior',scale:'local',currentTileId:null,activeFloor:0,
    tiles:[{...room,id:'studio-front'},{...hall,id:'studio-hall',floor:0},
      {...room,id:'studio-tech',x:25,pins:[{name:'Caretaker',presence:'simulated'}]}],
    roads:[{from:'studio-front',to:'studio-hall',kind:'walk',basis:'charted'},
      {from:'studio-hall',to:'studio-tech',kind:'staff door',basis:'charted'}]}
  const parsed = extractUnifiedDelta(JSON.stringify({statePatch:{},mapPatch:{localZones:[plan]}}))
  const result = applyMapDelta(atlas, parsed.mapPatch)
  const [zone] = result.chartedZones ?? []
  expect(zone.id).toBe('studio-interior')
  expect(zone.currentTileId).toBeNull()
  expect(zone.tiles[2].pins).toMatchObject([{id:'caretaker',name:'Caretaker',presence:'simulated'}])
  expect(zone.roads).toMatchObject([{from:'studio-front',to:'studio-hall',kind:'path',basis:'charted'},
    {from:'studio-hall',to:'studio-tech',kind:'door',label:'staff door',basis:'charted'}])
  const entered = finishAnalyze(JSON.stringify({statePatch:{},mapPatch:{local:{id:zone.id,currentTileId:'studio-front'}}}), result, state)
  expect(entered.map.maps.local.currentTileId).toBe('studio-front')
})

test('charted tile labels do not block Rebuild or Analyze or change the saved topology', () => {
  const atlas = emptyAtlasState('fixture')
  const draft = {localZones:[{...home, tiles:[
    {...room, kind:'  Building Entrance  '},
    {...hall, kind:'service corridor'},
    {...room, id:'work-bay', name:'Repair Bay', kind:'work bay', x:25, floor:2},
  ], roads:[...home.roads,{from:'hall',to:'work-bay',kind:'door'}]}]}
  for (const result of [applyMapDelta(atlas, draft), finishAnalyze(JSON.stringify({statePatch:{},mapPatch:draft}),atlas,state).map]) {
    const [zone] = result.chartedZones ?? []
    expect(zone.tiles.map(t => [t.id,t.name,t.kind,t.status])).toEqual([
      ['lobby','Lobby','exit','unexplored'],['hall','Second-floor landing','hallway','unexplored'],['work-bay','Repair Bay','other','unexplored'],
    ])
    expect(zone.roads.map(r => [r.from,r.to])).toEqual([['lobby','hall'],['hall','work-bay']])
    expect(zone.currentTileId).toBeNull()
  }
})

test('map kinds still reject malformed values and invalid changes to saved tiles with actionable errors', () => {
  const atlas = emptyAtlasState('fixture')
  expect(() => applyMapDelta(atlas,{localZones:[{...home,tiles:[{...room,kind:{category:'exit'}},hall]}]}))
    .toThrow(/localZones\[0\].tiles\[0\].kind: expected a nonempty string/)
  const saved = applyMapDelta(atlas,{local:home})
  const raw = JSON.stringify({statePatch:{},mapPatch:{local:{tiles:[{id:'lobby',kind:'unknown-new-kind'}]}}})
  expect(() => finishAnalyze(raw,saved,state)).toThrow(/tiles\[0\].kind: .*unknown-new-kind/)
  expect(saved.maps.local.tiles[0].kind).toBe('room')
})

test('local plan errors identify the field and never permit a player focus or an unrecognized route', () => {
  const atlas = emptyAtlasState('fixture')
  const apply = (plan: unknown) => applyMapDelta(atlas, {localZones:[plan]})
  expect(() => apply({...home,scale:'world'})).toThrow(/localZones\[0\].*\.scale.*local/)
  expect(() => apply({...home,currentTileId:'lobby'})).toThrow(/localZones\[0\].*\.currentTileId/)
  expect(() => apply({...home,description:'extra'})).toThrow(/localZones\[0\].*\.description/)
  expect(() => apply({...home,roads:[{from:'lobby',to:'hall',kind:'teleport'}]})).toThrow(/localZones\[0\].*roads\[0\]\.kind.*teleport/)
  expect(() => apply({...home,roads:[{from:'lobby',to:'missing',kind:'walk'}]})).toThrow(/localZones\[0\].*roads\[0\].*missing/)
  expect(atlas.chartedZones).toBeUndefined()
})

test('Analyze reopens the saved building at the same coordinates and keeps the place it left', () => {
  const atlas = applyMapDelta(emptyAtlasState('fixture'), {local:{id:'street',name:'Street',tiles:[{...room,id:'curb',name:'Curb',status:'current',pins:[{id:'kris',name:'Kris',isPlayer:true}]}]},localZones:[home]})
  const prior = atlas.chartedZones?.[0] as MapLayer
  const request = JSON.parse(prepareAnalyze([], atlas, state).prompt)
  expect(request.atlas.chartedZones).toEqual([{id:home.id,name:home.name,tiles:[{id:'lobby',name:'Lobby',floor:0},{id:'hall',name:'Second-floor landing',floor:2}]}])
  const raw = JSON.stringify({statePatch:{},mapPatch:{local:{id:home.id,currentTileId:'lobby'}}})
  const { map, noStoryChanges } = finishAnalyze(raw, atlas, state)
  expect(noStoryChanges).toBe(false)
  expect(map.maps.local.tiles.map(t=>[t.id,t.x,t.y,t.floor])).toEqual(prior.tiles.map(t=>[t.id,t.x,t.y,t.floor]))
  expect(map.maps.local.tiles[0].pins.map(p=>p.id)).toEqual(['kris'])
  expect(map.maps.local.tiles[0].status).toBe('current')
  expect(map.chartedZones?.map(l=>l.id)).toEqual(['street'])
  expect(map.chartedZones?.[0].tiles[0].pins).toEqual([])
  expect(atlas.maps.local.tiles[0].status).toBe('current')
})

test('off-screen cast pins can advance with explicit simulated provenance and become confirmed in scene', () => {
  let atlas = applyMapDelta(emptyAtlasState('fixture'), {region:{id:'city',name:'City',tiles:[{...room,id:'district_a',name:'District A',pins:[{id:'fixer',name:'Fixer',presence:'last_known'}]}, {...hall,id:'district_b',name:'District B',floor:0}]}})
  const analyze = (presence: string, toTile: string) => finishAnalyze(JSON.stringify({statePatch:{},mapPatch:{movePins:[{scale:'region',pinId:'fixer',toTile,presence}]}}),atlas,state).map
  expect(atlas.maps.region.tiles[0].pins[0]?.presence).toBe('last_known')
  atlas = analyze('simulated','district_b')
  expect(atlas.maps.region.tiles[1].pins).toMatchObject([{id:'fixer',name:'Fixer',presence:'simulated'}])
  atlas = analyze('confirmed','district_b')
  expect(atlas.maps.region.tiles[1].pins[0].presence).toBe('confirmed')
  expect(() => analyze('guessed','district_a')).toThrow(/presence/)
})

test('returning to a visited site does not redraw it after an uncharted arrival', () => {
  const initial = applyMapDelta(emptyAtlasState('fixture'), {local:{...home,currentTileId:'lobby',tiles:[{...room,status:'current',pins:[{id:'kris',name:'Kris',isPlayer:true}]},hall]}})
  const depart = JSON.stringify({statePatch:{},mapPatch:{local:{id:'street',name:'Street',currentTileId:'curb',tiles:[{...room,id:'curb',name:'Curb'}]}}})
  const {map:left} = finishAnalyze(depart,initial,state)
  expect(left.chartedZones?.map(l=>l.id)).toEqual([home.id])
  expect(left.maps.local.tiles[0].pins.map(p=>p.id)).toEqual(['kris'])
  const back = JSON.stringify({statePatch:{},mapPatch:{local:{id:home.id,currentTileId:'hall'}}})
  const {map:returned} = finishAnalyze(back,left,state)
  expect(returned.maps.local.activeFloor).toBe(2)
  expect(returned.maps.local.tiles[1].pins.map(p=>p.id)).toEqual(['kris'])
  expect(returned.maps.local.tiles.map(t=>[t.id,t.x,t.y])).toEqual(initial.maps.local.tiles.map(t=>[t.id,t.x,t.y]))
})

test('regional rebuild preserves a large district roster without a local-pin cap', () => {
  const pins = Array.from({length:32},(_,i)=>({id:`npc_${i}`,name:`Character ${i}`,presence:'last_known'}))
  const next = applyMapDelta(emptyAtlasState('fixture'),{region:{id:'city',name:'City',tiles:[{...room,pins}]}})
  expect(next.maps.region.tiles[0].pins).toHaveLength(pins.length)
})

test('a saved building cannot be redrawn by an ordinary arrival patch', () => {
  const atlas = applyMapDelta(emptyAtlasState('fixture'), {localZones:[home]})
  const raw = JSON.stringify({statePatch:{},mapPatch:{local:{id:home.id,currentTileId:'lobby',tiles:[{id:'lobby',x:25}]}}})
  expect(() => finishAnalyze(raw,atlas,state)).toThrow(/saved layout/)
})

test('ahead-of-play drafts cannot move the player or replace saved layouts', () => {
  const atlas = applyMapDelta(emptyAtlasState('fixture'), {localZones:[home]})
  expect(() => finishAnalyze(JSON.stringify({statePatch:{},mapPatch:{localZones:[{...home, tiles:[{...room,x:25}]}]}}),atlas,state)).toThrow(/already charted/)
  expect(() => applyMapDelta(atlas,{localZones:[{id:'other',name:'Another building',tiles:[{...room,pins:[{id:'kris',name:'Kris',isPlayer:true}]}]}]})).toThrow(/player/)
  expect(() => applyMapDelta(atlas,{localZones:[{id:'other',name:'Another building',tiles:[room,hall]}]})).toThrow(/connect/)
  expect(atlas.chartedZones?.[0].tiles[0].x).toBe(0)
})
