import { expect, test } from 'bun:test'
import { applyAnalyzeMap } from '../src/analyze-map.js'
import { emptyAtlasState } from '../src/geometry.js'

type Bag = Record<string, any>
const chat = 'triage-chat', uid = 'triage-user'
const configKey = 'lumi-atlas-v1/config.json'
const legacyKey = `lumi-atlas-v1/chats/${chat}.json`
const jsonKey = `lumi-atlas-v2/chats/${chat}.json`
const quiet = { statePatch: {}, mapPatch: {} }
const draftKey = `lumi-atlas-v2/rebuild-drafts/${chat}.json`
const commitKey = `lumi-atlas-v2/rebuild-commits/${chat}.json`
const longRows = () => Array.from({length:72}, (_, i) => msg(`long${i}`, i % 2 ? 'assistant' : 'user',
  `${i === 0 ? 'Opening facts: Ferry Guild.' : i === 37 ? 'Middle facts: Reed Bank.' : i === 71 ? 'Current reply: North Dock.' : `Scene ${i}.`} ${'Unrelated scene prose. '.repeat(72)}`))

const groupedStages = ['personal','simulation','map']
const revealedLedger = '<details class="ldg-source"><activation>REVEALED</activation><awakening_evidence>Player confirmed</awakening_evidence><reveal_event>Gate opened</reveal_event>' +
  '<ledger_status><progression>Level 3 | EXP: 12/50</progression></ledger_status><transactions>+2 EXP already applied</transactions><notifications>∅</notifications><checks>∅</checks></details>'

function rebuildStage(request: Bag): string {
  return request.messages[0].content.match(/LumiAtlas Rebuild step: ([\w:-]+)/)?.[1] ?? 'compact'
}

function groupedResponse(stage: string) {
  const cast = (row: (i:number) => unknown) => Object.fromEntries(Array.from({length:36}, (_, i) => [`Actor ${i}`,row(i)]))
  switch (stage) {
    case 'personal': return {statePatch:{
      entity_state:cast(i => ({persona:`Profile ${i}. ${'Observed trait '.repeat(38)}`})),
      entityMem:cast(i => [`Memory ${i}. ${'Remembered event '.repeat(22)}`]),
      inv:{items:{compass:{name:'Brass compass',quantity:'1'}}},
      dam:{'Actor 0→Actor 1':{intent:'Help the crew'}}, pair:{'Actor 0↔Actor 1':{mode:'WARM'}},
    }, mapPatch:{}}
    case 'simulation': return {statePatch:{
      thoughts:{'Ferry Captain':{tQ1:'Catch the tide.'}, 'Actor 35':{tQ1:'Not here.'}},
      world:{time:'Dusk',loc:'North Dock'}, onscreen:{'Ferry Captain':{move:'Wait'}},
      offscreen_agendas:cast(i => ({loc:'Reed Bank',why:'Keep the route open for the ferry',agenda:`Agenda ${i}. ${'Inspect the ferry crossing. '.repeat(34)}`})),
      locations:{loc_rend:{bank:{name:'Reed Bank'}}}, reputation:{'Ferry Guild':{standing:'Trusted'}},
      tracks:{main:'The crossing'}, arc:{info:'Return to the docks'}, leads:{active_leads:{append:['Visit port']}},
      chekhov:{chamber:{append:['Letter']}}, story_notes:{threads:'Find the ferry'}, notebook:{ent:{append:['Tide out']}}, vent:{vent:'Stand by'},
    }, mapPatch:{}}
    case 'map': return {statePatch:{}, mapPatch:{
      local:{id:'wharf',name:'Wharf',tiles:[{id:'pier',name:'Pier'}]},
      region:{id:'river',name:'River',tiles:[{id:'bank',name:'Reed Bank'}]},
      world:{id:'coast',name:'Coast',tiles:[{id:'delta',name:'Delta'}]},
      localZones:[{id:'north-dock',name:'North Dock',tiles:[{id:'entrance',name:'Entrance'}]}],
    }}
    case 'ledger': return {ledger:'unchanged'}
    case 'compact': return quiet
    default: throw new Error(`Unexpected Rebuild stage ${stage}`)
  }
}

function stagedFixture(options: {
  stopAt?: string
  respond?: (stage:string, attempt:number) => {content:string; finish_reason?:string} | undefined
} = {}) {
  const seen: {stage: string; text: string; output: number}[] = []
  function reply(request: Bag) {
    const stage = rebuildStage(request)
    seen.push({stage,text:request.messages[1].content,output:request.parameters.max_tokens})
    if (stage === options.stopAt) throw new Error('Connection interrupted')
    const response = options.respond?.(stage, seen.filter(call => call.stage === stage).length)
    return {finish_reason:'stop',...(response ?? {content:JSON.stringify(groupedResponse(stage))})}
  }
  return {seen, raw:reply, stream:async function* (request: Bag) { yield {type:'done',...reply(request)} }}
}
let sequence = 0
function msg(id: string, role: 'user' | 'assistant' | 'system', content: string, hidden = false) {
  return { id, role, content, name: role === 'user' ? 'Kris Lyons' : 'Narrator', swipe_id: 0, hidden }
}
const old = [msg('u1','user','Old turn only: I take in the city.'), msg('a1','assistant','Old reply only: night falls.')]
function legacy() {
  return { schema: 1, config: {enabled:true, autoUpdate:true},
    state: {...emptyAtlasState(chat), updatedAt:'2026-01-01T00:00:00.000Z', analyzedMessageId:'a1', analyzedMessageCount:2},
    sourceRevision: {id:'a1',role:'assistant',swipe_id:0,content:old[1].content},
    archives: {local:[],region:[],world:[]}, internalState: {sections:{
      world:'<state:world><ct>28</ct><user_pos>By the column</user_pos><time>Dusk</time></state:world>',
      inv:'<state:inv><inv>Brass compass</inv></state:inv>'
    }} }
}
async function harness(rows: ReturnType<typeof msg>[], initial: Record<string, unknown> = {[legacyKey]:legacy()}) {
  const files = new Map<string, any>(Object.entries({...initial, [configKey]:{connectionId:'selected',reasoningMode:'inherit'}}))
  const requests: Bag[] = [], notices: Bag[] = [], bgReads: string[] = [], writes: string[] = []
  const handlers = new Map<string, Function>()
  let frontend!: Function
  let intercept!: Function
  const result: {next: unknown; during?:()=>void; duringSave?:(key:string)=>void; finish?:string; unfinished?:boolean} = {next:quiet}
  ;(globalThis as Bag).spindle = {
    host:{capabilities:{'chat-lean-messages-v1':1}}, permissions:{has:()=>true,onChanged:()=>()=>{}},
    userStorage:{getJson:async(key:string,{fallback}:Bag)=>structuredClone(files.has(key)?files.get(key):fallback),setJson:async(key:string,v:unknown)=>{result.duringSave?.(key);files.set(key,structuredClone(v));writes.push(key)},delete:async(key:string)=>{files.delete(key)}},
    connections:{list:async()=>[{id:'selected',name:'Chosen connection',model:'fixture-model',provider:'fixture',
      api_url:'https://fixture.example.invalid/v1',updated_at:1,reasoning_bindings:{settings:{apiReasoning:false,reasoningEffort:'auto'}}}]},
    chats:{get:async()=>({id:chat,character_id:'char'}),getActive:async()=>({id:chat})},
    chat:{getMessages:async(_id:string,opt?:Bag)=>structuredClone(opt?.tail ? rows.slice(-opt.tail) : rows)},
    characters:{get:async()=>{bgReads.push('card');return {name:'CardOnlyMarker',description:'Character card context'}}},
    personas:{getActive:async()=>{bgReads.push('persona');return {name:'Kris Lyons',description:'PersonaOnlyMarker'}}},
    world_books:{getActivated:async()=>{bgReads.push('lore');return [{id:'lore'}]},entries:{get:async()=>({content:'LoreOnlyMarker'})}},
    generate:{rawStream:async function* (r:Bag){requests.push(r);result.during?.();if(result.unfinished){yield {type:'token',token:JSON.stringify(result.next)};return}yield {type:'done',content:JSON.stringify(result.next),finish_reason:result.finish ?? 'stop'}}},
    on:(ev:string,fn:Function)=>{handlers.set(ev,fn);return ()=>{}},onFrontendMessage:(fn:Function)=>{frontend=fn},registerInterceptor:(fn:Function)=>{intercept=fn;return ()=>{}},sendToFrontend:(m:Bag)=>notices.push(m),log:{info:()=>{},warn:()=>{},error:()=>{}}
  }
  const backend = process.env.LUMIATLAS_TEST_DIST ? '../dist/backend.js' : '../src/backend.js'
  await import(`${backend}?triage-workflow=${++sequence}`)
  const until = async (check:()=>boolean) => { for(let i=0;i<250;i++){if(check())return;await Bun.sleep(4)} throw new Error(`No terminal status: ${notices.at(-1)?.message}`) }
  async function run(mode:'update'|'light'|'rebuild'|'auto'|'edit'='update', instruction?: string) {
    const n = notices.length
    if(mode === 'auto') {
      const generationId = `g-${rows.at(-1)!.id}`
      const base = {chatId:chat,generationId,generationType:'normal'}
      handlers.get('GENERATION_STARTED')!(base, uid)
      handlers.get('GENERATION_ENDED')!({...base,messageId:rows.at(-1)!.id},uid)
    } else await frontend({type:'analyze',chatId:chat,mode,instruction},uid)
    await until(()=>notices.slice(n).some(x=>x.type==='status' && ['ready','error','stale'].includes(x.status)))
    return notices.at(-1)!
  }
  return {run,rows,result,requests,notices,bgReads,files,writes,until,send:(payload:Bag)=>frontend(payload,uid),event:(ev:string,payload:Bag)=>handlers.get(ev)!({chatId:chat,...payload},uid),init:async()=>{await frontend({type:'init',chatId:chat},uid);return notices.at(-1)!},rp:(context:Bag={},content='Next.')=>intercept([{role:'user',__isChatHistory:true,content}],{userId:uid,chatId:chat,...context})}
}

test('Light Rebuild catches up missed replies in one patch without re-reading lore or redrawing Atlas', async()=>{
  const saved = legacy()
  saved.internalState.sections.world = saved.internalState.sections.world.replace('<time>Dusk</time>', '<time><!-- deliberate formatting -->Dusk</time>')
  const rows = [...old, msg('u2','user','I leave the column.'),msg('a2','assistant','The gate closes.'),msg('u3','user','I take the ferry.'),msg('a3','assistant','You reach the quay by nightfall.')]
  const h = await harness(rows,{[legacyKey]:saved})
  h.result.next = {statePatch:{world:{time:'Night',loc:'Quay'}}, mapPatch:{}}
  const updated = await h.run('light')
  expect(updated.status, updated.message).toBe('ready')
  expect(h.requests).toHaveLength(1)
  const prompt = h.requests[0].messages
  expect(prompt[0].content).toContain('Light Rebuild')
  expect(prompt[1].content).toContain('The gate closes.')
  expect(prompt[1].content).toContain('You reach the quay by nightfall.')
  expect(prompt[1].content).not.toContain('Old turn only')
  expect(h.bgReads).toEqual([])
  expect(updated.internalState.sections.world).toContain('<ct>30</ct>')
  expect(updated.internalState.sections.world).toContain('<!-- deliberate formatting -->Night')
  expect(updated.internalState.sections.inv).toBe(saved.internalState.sections.inv)
  expect(updated.state.maps).toEqual(saved.state.maps)
  expect(h.files.get(jsonKey).sourceRevision.id).toBe('a3')
  expect(h.files.has(draftKey)).toBe(false)
})

test('Light Rebuild compares a recent edited reply with its saved before-image after restart', async()=>{
  const rows = [...old, msg('u2','user','I look.'),msg('a2','assistant',`The clerk hands you a key. ${revealedLedger}`),msg('u3','user','I wait.'),msg('a3','assistant','The clerk closes the booth.')]
  const h = await harness(rows)
  // First establish the branch sequentially to test reconciliation, not Ledger reconstruction.
  rows.splice(4,2)
  h.result.next = {statePatch:{inv:{items:{key:{name:'Brass key'}}},world:{time:'Dusk'}},mapPatch:{}}
  expect((await h.run()).status).toBe('ready')
  rows.push(msg('u3','user','I wait.'),msg('a3','assistant','The clerk closes the booth.'))
  h.result.next = quiet
  expect((await h.run()).status).toBe('ready')
  rows[3] = {...rows[3], swipe_id:1, content:'The clerk keeps the key.'}
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  await h.until(()=>h.notices.some(n=>n.status==='stale'))
  const restart = await harness(rows,Object.fromEntries(h.files))
  restart.result.next = {statePatch:{inv:{items:{key:null}}},mapPatch:{}}
  const status = await restart.run('light')
  expect(status.status,status.message).toBe('ready')
  expect(status.internalState.ledger).toBeUndefined()
  expect(status.internalState.sections.inv).not.toContain('Brass key')
  const request = JSON.parse(restart.requests[0].messages[1].content)
  expect(request.withdrawn[0].content).toContain('hands you a key')
  expect(request.current[0].content).toContain('keeps the key')
  expect(restart.requests).toHaveLength(1)
  expect(restart.bgReads).toEqual([])
  expect(status.internalState.sections.world).toContain('<ct>30</ct>')
})

test('Light Rebuild catches up an older save after Analyze reported a gap', async()=>{
  const rows = [...old,msg('a2','assistant','The ferry docks.'),msg('a3','assistant','The gate closes.')]
  const h = await harness(rows)
  expect((await h.run()).status).toBe('stale')
  const restart = await harness(rows,Object.fromEntries(h.files))
  const updated = await restart.run('light')
  expect(updated.status,updated.message).toBe('ready')
  expect(updated.internalState.sections.world).toContain('<ct>30</ct>')
  expect(restart.requests).toHaveLength(1)
})

test('a deep edit outside the verified Light Rebuild window does not dispatch a model', async()=>{
  const rows = longRows()
  const h = await harness(rows,{})
  const fixture = stagedFixture()
  ;(globalThis as Bag).spindle.generate.rawStream = fixture.stream
  expect((await h.run('rebuild')).status).toBe('ready')
  const before = structuredClone(h.files.get(jsonKey))
  rows[1] = {...rows[1],content:'An entirely different opening.'}
  const restart = await harness(rows,Object.fromEntries(h.files))
  const status = await restart.run('light')
  expect(status.message).toContain('Full Rebuild')
  expect(restart.requests).toHaveLength(0)
  expect(restart.files.get(jsonKey)).toEqual(before)
  expect((await restart.init()).state.stale).toBe(true)
})

test('Light Rebuild rolls back if any comparison evidence changes during publication', async()=>{
  const rows = [...old,msg('a2','assistant','I close the gate.'),msg('a3','assistant','Off to the docks.')]
  const h = await harness(rows)
  expect((await h.run('light')).status).toBe('ready')
  const before = structuredClone(h.files.get(jsonKey))
  rows[2] = {...rows[2],content:'The gate stays open.'}
  h.result.next = {statePatch:{world:{time:'Night'}},mapPatch:{}}
  h.result.duringSave = key => {
    if (key !== jsonKey) return
    h.result.duringSave = undefined
    rows[2] = {...rows[2],content:'The gate is gone.'}
  }
  const start = h.notices.length
  await h.send({type:'analyze',chatId:chat,mode:'light'})
  await h.until(()=>h.notices.slice(start).some(n=>['idle','error','ready'].includes(n.status)))
  expect(h.notices.at(-1)?.status).not.toBe('ready')
  expect(h.files.get(jsonKey)).toEqual(before)
  expect(h.files.has(commitKey)).toBe(false)
  const restart = await harness(rows,Object.fromEntries(h.files))
  expect((await restart.init()).state.stale).toBe(true)
  expect(JSON.stringify(await restart.rp())).not.toContain('LumiAtlas scene brief')
})

test('Light Rebuild stays stale when evidence changes while closing the journal', async()=>{
  const rows = [...old,msg('a2','assistant','The gate closes.'),msg('a3','assistant','The clerk waits.')]
  const h = await harness(rows)
  expect((await h.run('light')).status).toBe('ready')
  rows[2] = {...rows[2],content:'The gate stays open.'}
  h.result.next = {statePatch:{world:{time:'Night'}},mapPatch:{}}
  const storage = (globalThis as Bag).spindle.userStorage
  const del = storage.delete
  storage.delete = async (path:string,...args:unknown[]) => {
    await del(path,...args)
    if (path === commitKey) rows[2] = {...rows[2],content:'The gate is gone.'}
  }
  const start = h.notices.length
  await h.send({type:'analyze',chatId:chat,mode:'light'})
  await h.until(()=>h.notices.slice(start).some(n=>n.status==='idle' || n.status==='stale' || n.status==='error'))
  expect(h.notices.at(-1)?.status).not.toBe('ready')
  const restart = await harness(rows,Object.fromEntries(h.files))
  expect((await restart.init()).state.stale).toBe(true)
  expect(JSON.stringify(await restart.rp())).not.toContain('LumiAtlas scene brief')
})

test('Light Rebuild catches a deletion masked by appended replies without replaying unrelated history', async()=>{
  const rows = [...old,msg('a2','assistant','You buy a key.'),msg('a3','assistant','You wait.')]
  const h = await harness(rows)
  expect((await h.run('light')).status).toBe('ready')
  rows.splice(2,1)
  rows.push(msg('a4','assistant','The gate closes.'))
  h.event('MESSAGE_DELETED',{messageId:'a2'})
  await h.until(()=>h.notices.some(n=>n.status==='stale'))
  expect(JSON.stringify(await h.rp())).not.toContain('LumiAtlas scene brief')
  expect((await h.run('light')).status).toBe('ready')
  const request = JSON.parse(h.requests.at(-1)!.messages[1].content)
  expect(request.withdrawn[0].content).toBe('You buy a key.')
  expect(request.current.map((m:Bag)=>m.content)).toEqual(['You wait.','The gate closes.'])
  expect(h.requests).toHaveLength(2)
})

test('Light Rebuild preserves the post-build swipe base on a quiet check', async()=>{
  const rows = [...old,msg('a2','assistant','Check the compass.')]
  const h = await harness(rows)
  expect((await h.run()).status).toBe('ready')
  const before = h.files.get(jsonKey).previousTurn
  h.result.next = {statePatch:{world:{time:'Dusk'}},mapPatch:{}}
  expect((await h.run('light')).status).toBe('ready')
  h.result.next = quiet
  expect(h.files.get(jsonKey).previousTurn).toEqual(before)
  rows[2] = {...rows[2],swipe_id:1,content:'The compass is missing.'}
  expect((await h.run()).status).toBe('ready')
  expect(h.requests[2].messages[0].content).not.toContain('Light Rebuild')
  expect(h.bgReads).toEqual([])
})

test('a new completed reply auto-runs Light Rebuild when recent history is stale', async()=>{
  const rows = [...old,msg('a2','assistant','The gate closes.'),msg('a3','assistant','The clerk waits.')]
  const h = await harness(rows)
  expect((await h.run('light')).status).toBe('ready')
  rows[2] = {...rows[2],content:'The gate stays open.'}
  h.event('MESSAGE_EDITED',{message:rows[2]})
  await h.until(()=>h.notices.some(n=>n.status==='stale'))
  rows.push(msg('u4','user','I leave.'),msg('a4','assistant','You reach the docks.'))
  h.result.next = quiet
  await h.run('auto')
  expect(h.requests.at(-1)!.messages[0].content).toContain('Light Rebuild')
  expect(h.files.get(jsonKey).sourceRevision.id).toBe('a4')
  expect(h.files.get(jsonKey).state.stale).toBe(false)
})

test('a late history event does not invalidate a committed Light Rebuild', async()=>{
  const rows = [...old,msg('a2','assistant','The gate closes.'),msg('a3','assistant','The clerk waits.')]
  const h = await harness(rows)
  expect((await h.run('light')).status).toBe('ready')
  rows[2] = {...rows[2],content:'The gate stays open.'}
  expect((await h.run('light')).status).toBe('ready')
  h.event('MESSAGE_EDITED',{message:rows[2]})
  await h.send({type:'set_chat_config',chatId:chat,autoUpdate:false})
  expect((await h.init()).state.stale).toBe(false)
})

test('an older deletion outside a legacy repair window cannot be certified by Light Rebuild', async()=>{
  const rows = [...longRows(),...old,msg('a2','assistant','The gate closes.')]
  const h = await harness(rows)
  expect((await h.run()).status).toBe('ready')
  expect(h.files.get(jsonKey).storyWindow.prefixDigest).toBeUndefined()
  const [removed] = rows.splice(4,1)
  h.event('MESSAGE_DELETED',{messageId:removed.id})
  await h.until(()=>h.notices.some(n=>n.status==='stale'))
  expect((await h.run('light')).message).toContain('Full Rebuild')
  expect(h.requests).toHaveLength(1)
})

test('Light Rebuild compares older evidence even when the last reply has a replay checkpoint', async()=>{
  const rows = [...old,msg('a2','assistant','The gate closes.'),msg('a3','assistant','The clerk waits.'),msg('a4','assistant','You buy a key.')]
  const h = await harness(rows.slice(0,4))
  expect((await h.run('light')).status).toBe('ready')
  h.rows.push(rows[4])
  expect((await h.run()).status).toBe('ready')
  h.rows[2] = {...h.rows[2],content:'The gate stays open.'}
  h.rows[4] = {...h.rows[4],swipe_id:1,content:'You buy a lamp.'}
  expect((await h.run('light')).status).toBe('ready')
  const latest = h.requests.at(-1)!
  expect(latest.messages[0].content).toContain('Light Rebuild')
  expect(JSON.parse(latest.messages[1].content).withdrawn[0].content).toContain('The gate closes.')
})

test('a rejected Light Rebuild remains visibly stale and withheld after restart', async()=>{
  const rows = [...old,msg('a2','assistant','The gate closes.'),msg('a3','assistant','The clerk waits.')]
  const h = await harness(rows)
  expect((await h.run('light')).status).toBe('ready')
  rows[2] = {...rows[2],content:'The gate stays open.'}
  h.result.next = {needsFullRebuild:true}
  expect((await h.run('light')).status).toBe('error')
  const restart = await harness(rows,Object.fromEntries(h.files))
  expect((await restart.init()).state.stale).toBe(true)
  expect(JSON.stringify(await restart.rp())).not.toContain('LumiAtlas scene brief')
})

test('Light Rebuild does not adopt an older reveal outside its verified evidence', async()=>{
  const rows = [...longRows(),...old,msg('a2','assistant',`Open the gate. ${revealedLedger}`)]
  rows[1] = {...rows[1],content:`An earlier moment. ${revealedLedger.replace('12/50','99/100')}`}
  const h = await harness(rows)
  expect((await h.run()).status).toBe('ready')
  rows[rows.length-1] = {...rows.at(-1)!,content:'The gate stays shut.'}
  // Invalidate the exact replay base with a change within the evidence window.
  rows[rows.length-3] = {...rows.at(-3)!,content:'I change my mind.'}
  const repaired = await h.run('light')
  expect(repaired.status).toBe('ready')
  expect(repaired.internalState.ledger).toBeUndefined()
  expect(h.files.get(jsonKey).storyWindow.prefixDigest).toBeUndefined()
})

test('a refused legacy-only Light Rebuild stays withheld after restart without rewriting legacy', async()=>{
  const h = await harness(old)
  const before = structuredClone(h.files.get(legacyKey))
  h.result.next = {needsFullRebuild:true}
  expect((await h.run('light')).status).toBe('error')
  const restart = await harness(old,Object.fromEntries(h.files))
  expect((await restart.init()).state.stale).toBe(true)
  expect(JSON.stringify(await restart.rp())).not.toContain('LumiAtlas scene brief')
  expect(h.files.get(legacyKey)).toEqual(before)
})

test('an external checkpoint change after seed load blocks Light Rebuild without overwriting it', async()=>{
  const h = await harness([...old,msg('a2','assistant','The gate closes.')])
  expect((await h.run()).status).toBe('ready')
  const external = structuredClone(h.files.get(jsonKey))
  external.state.notes = ['Newer external checkpoint']
  h.rows[1] = {...h.rows[1],content:'The sun stays up.'}
  const hostChat = (globalThis as Bag).spindle.chat
  const get = hostChat.getMessages
  let changed = false
  hostChat.getMessages = async (...args: unknown[]) => {
    if (!changed) { changed = true; h.files.set(jsonKey,external) }
    return get(...args)
  }
  expect((await h.run('light')).status).toBe('error')
  expect(h.files.get(jsonKey)).toEqual(external)
})

test.each(['<!-- offset -->28','028'])('a quiet Light Rebuild preserves the legacy turn counter %s', async(counter)=>{
  const saved = legacy()
  saved.internalState.sections.world = saved.internalState.sections.world.replace('>28<',`>${counter}<`)
  const h = await harness(old,{[legacyKey]:saved})
  const result = await h.run('light')
  expect(result.status,result.message).toBe('ready')
  expect(result.internalState.sections.world).toBe(saved.internalState.sections.world)
})

test.each(['redraw','unfocused zone','evicted plan'])('Light Rebuild rejects a map patch that would cause %s', async(kind)=>{
  const saved = legacy()
  let atlas = applyAnalyzeMap(saved.state,{local:{id:'dock',name:'Dock',currentTileId:'pier',tiles:[{id:'pier',name:'Pier'}]},
    region:{id:'river',name:'River',tiles:[{id:'bank',name:'Bank',x:0,y:0,w:15,h:15}]}})
  if (kind === 'evicted plan') atlas = applyAnalyzeMap(atlas,{localZones:Array.from({length:20},(_,i)=>({id:`zone-${i}`,name:`Zone ${i}`,tiles:[{id:'door',name:'Door'}]}))})
  Object.assign(saved.state,atlas)
  const h = await harness([...old,msg('a2','assistant','You arrive at the market gate.')],{[legacyKey]:saved})
  const mapPatch = kind === 'redraw' ? {region:{tiles:[{id:'bank',x:30}]}} :
    {local:{id:'market',name:'Market',tiles:[{id:'gate',name:'Gate'}],...(kind === 'evicted plan' ? {currentTileId:'gate'} : {})}}
  h.result.next = {statePatch:{world:{loc:'Market'}},mapPatch}
  const result = await h.run('light')
  expect(result.status).toBe('error')
  expect(h.files.has(jsonKey)).toBe(false)
})

test('Light Rebuild never escalates to reconstruction on a refusal or a bad patch', async()=>{
  for(const proposal of [{needsFullRebuild:true},{statePatch:{world:{ct:'99'}},mapPatch:{}}]) {
    const h = await harness(old)
    h.result.next = proposal
    expect((await h.run('light')).status).toBe('error')
    expect(h.requests).toHaveLength(1)
    expect(h.bgReads).toEqual([])
    expect(h.writes.every(path => path.includes('/repair-veto/'))).toBe(true)
  }
})

test('first build requests an actionable arc and writes it through the compact path', async()=>{
  const h = await harness([...old,msg('a2','assistant','The ferry guild stopped accepting the old tokens.')],{})
  h.result.next = {statePatch:{arc:{info:'The ferry guild changes the toll',phase:'ki',next:'If regulars arrive, let the toll clerk turn a regular away.',spine:'Ki: rationing begins. Sho: split loyalties. Ten: discover parallel manifests. Ketsu: the dock votes.'},chekhov:{locked:{append:['Old token | chamber after the clerk identifies the mint']}}},mapPatch:{}}
  const saved = await h.run()
  expect(saved.status).toBe('ready')
  expect(saved.internalState.sections.arc).toContain('parallel manifests')
  expect(h.requests[0].messages[1].content).toContain('Kishōtenketsu')
  expect(h.requests[0].messages[1].content).toContain('plan ahead')
  expect(h.requests).toHaveLength(1)
})

test('story plans persist, reach RP, and cannot follow a discarded swipe', async()=>{
  const h = await harness([...old, msg('a2','assistant','The toll clerk fingers a blue ferry seal.')])
  h.result.next = {statePatch:{
    arc:{info:'The ferry guild is rationing crossings',phase:'sho',next:'If the late ferry docks, the clerk checks the passenger list.',ten:'PRIVATE TURN: the list was a decoy',ketsu:'PRIVATE END: the guild splits'},
    chekhov:{chamber:{append:['Blue ferry seal | the clerk touches it | compare it with the manifest if shown']},locked:{append:['LOCKED brass die | only after the clerk talks']},fired:{append:['SPENT ticket clue']}}
  },mapPatch:{}}
  const saved = await h.run()
  expect(saved.status).toBe('ready')
  expect(saved.internalState.sections.arc).toContain('PRIVATE TURN')
  const request = h.requests[0]
  expect(request.messages[0].content).toContain('Kishōtenketsu')
  expect(request.messages[0].content).toContain('plan ahead')
  expect(h.requests).toHaveLength(1)

  const reloaded = await harness(h.rows,Object.fromEntries(h.files))
  const rp = JSON.stringify(await reloaded.rp())
  expect(rp).toContain('If the late ferry docks')
  expect(rp).toContain('Blue ferry seal')
  for (const hidden of ['PRIVATE TURN','PRIVATE END','LOCKED brass die','SPENT ticket clue']) expect(rp).not.toContain(hidden)
  const regen = JSON.stringify(await reloaded.rp({generationType:'regenerate', excludeMessageId:'a2'}))
  expect(regen).not.toContain('Blue ferry seal')
  expect(regen).toContain('By the column')
  reloaded.rows[reloaded.rows.length - 1] = {...msg('a2','assistant','The clerk shut the booth without a word.'),swipe_id:1}
  expect((await reloaded.run()).status).toBe('ready')
  expect(reloaded.requests).toHaveLength(1)
  expect(reloaded.requests[0].messages[1].content).not.toContain('Blue ferry seal')
  expect(JSON.stringify(await reloaded.rp())).not.toContain('Blue ferry seal')
})

test('Analyze names legacy agenda holes, rejects a quiet turn, then accepts paired backfill', async()=>{
  const saved = legacy()
  Object.assign(saved.internalState.sections,{offscreen_agendas:'<state:offscreen_agendas><ent_off><name>Iona</name><loc>Pier</loc></ent_off></state:offscreen_agendas>'})
  const h = await harness([...old,msg('a2','assistant','The tide rises.')],{[legacyKey]:saved})
  const failed = await h.run()
  expect(failed.status).toBe('error')
  expect(failed.message).toMatch(/Iona.*agenda.*why/)
  expect(h.requests[0].messages[1].content).toMatch(/backfill.*Iona/i)
  expect(h.requests).toHaveLength(1)
  expect(h.files.has(jsonKey)).toBe(false)
  const agenda = 'Coil the lines\nLoad the crates', why = 'Keep the deck clear\nMeet the sailing deadline'
  h.result.next = {statePatch:{offscreen_agendas:{Iona:{agenda,why}}},mapPatch:{}}
  expect((await h.run()).internalState.sections.offscreen_agendas).toContain(`<agenda>${agenda}</agenda><why>${why}</why>`)
})

test.each(['XML','ops'])('compact first build rejects placeholder whereabouts in decoded %s', async(format)=>{
  const h = await harness(old,{})
  const xml = '<ent_off><name>Iona</name><loc>Unknown</loc><agenda>Count coils</agenda><why>Stock the ferry</why></ent_off>'
  const offscreen_agendas = format === 'XML' ? `<state:offscreen_agendas>${xml}</state:offscreen_agendas>` : {ops:[{op:'append',path:[],xml}]}
  h.result.next = {statePatch:{offscreen_agendas},mapPatch:{}}
  const result = await h.run()
  expect(result.status).toBe('error')
  expect(result.message).toMatch(/Iona.*loc/)
  expect(h.files.has(jsonKey)).toBe(false)
})

const legacyOffscreenNote = 'Iona — counting crates at North Pier to reconcile the tally.'
const offscreenSeed = `<state:offscreen_agendas>${legacyOffscreenNote}</state:offscreen_agendas>`
const ionaAgenda = {loc:'North Pier',agenda:'Counting crates',why:'Reconcile the tally'}
const ionaRow = '<ent_off><name>Iona</name><loc>North Pier</loc><agenda>Counting crates</agenda><why>Reconcile the tally</why></ent_off>'

test('ordinary Analyze saves a quiet legacy off-screen note and later adds and reloads a named row', async()=>{
  const saved = legacy()
  Object.assign(saved.internalState.sections,{offscreen_agendas:offscreenSeed})
  const h = await harness([...old,msg('a2','assistant','The tide rises.')],{[legacyKey]:saved})
  const unchanged = await h.run('auto')
  expect(unchanged.status).toBe('ready')
  expect(unchanged.internalState.sections.offscreen_agendas).toBe(offscreenSeed)
  expect(h.requests).toHaveLength(1)
  const data = JSON.parse(h.requests[0].messages[1].content)
  expect(data.backfill).toBeUndefined()
  expect(data.atlas.state.offscreen_agendas).toEqual({})
  expect(data.atlas.legacyOffscreenNotes).toEqual([legacyOffscreenNote])

  h.rows.push(msg('a3','assistant','Shipping resumes.'))
  h.result.next = {statePatch:{offscreen_agendas:{Iona:ionaAgenda}},mapPatch:{}}
  const updated = await h.run('auto')
  expect(updated.status).toBe('ready')
  const coexist = offscreenSeed.replace('</state:offscreen_agendas>', `${ionaRow}</state:offscreen_agendas>`)
  expect(updated.internalState.sections.offscreen_agendas).toBe(coexist)
  expect(h.requests).toHaveLength(2)

  const restarted = await harness(h.rows,Object.fromEntries(h.files))
  expect((await restarted.init()).internalState.sections.offscreen_agendas).toBe(coexist)
  restarted.rows.push(msg('a4','assistant','The ships wait.'))
  expect((await restarted.run('auto')).internalState.sections.offscreen_agendas).toBe(coexist)
  expect(restarted.requests).toHaveLength(1)
  const reloaded = JSON.parse(restarted.requests[0].messages[1].content)
  expect(reloaded.atlas.state.offscreen_agendas).toEqual({Iona:ionaAgenda})
  expect(reloaded.atlas.legacyOffscreenNotes).toEqual([legacyOffscreenNote])
})

test('compact Rebuild can append a named row with ops without changing the saved note', async()=>{
  const rows = [...old, msg('a2','assistant',`Shipping resumes.<internal_states>${offscreenSeed}</internal_states>`)]
  const h = await harness(rows)
  h.result.next = {statePatch:{offscreen_agendas:{ops:[{op:'append',path:[],xml:ionaRow}]}},mapPatch:{}}
  const result = await h.run('rebuild')
  expect(result.status).toBe('ready')
  expect(result.internalState.sections.offscreen_agendas).toBe(offscreenSeed.replace('</state:offscreen_agendas>', `${ionaRow}</state:offscreen_agendas>`))
  expect(h.requests).toHaveLength(1)
})

test.each([
  ['new XML prose', '', `<state:offscreen_agendas>${legacyOffscreenNote}${ionaRow}</state:offscreen_agendas>`, /legacy off-screen prose/i],
  ['changed XML prose', offscreenSeed, '<state:offscreen_agendas>Invented note.</state:offscreen_agendas>', /bounded edits.*offscreen_agendas/i],
  ['ops prose inside a new row', offscreenSeed, {ops:[{op:'append',path:[],xml:ionaRow.replace('<name>', 'Invented note.<name>')}]}, /Iona.*prose/i],
] as const)('compact Rebuild rejects %s without writing over a prior Atlas', async(_label, seed, offscreen_agendas, diagnostic)=>{
  const saved = legacy()
  const rows = [...old, msg('a2','assistant',`Shipping resumes.${seed ? `<internal_states>${seed}</internal_states>` : ''}`)]
  const h = await harness(rows, {[legacyKey]:saved})
  h.result.next = {statePatch:{offscreen_agendas},mapPatch:{}}
  const result = await h.run('rebuild')
  expect(result.status).toBe('error')
  expect(result.message).toMatch(diagnostic)
  expect(h.files.has(jsonKey)).toBe(false)
  expect(h.files.get(legacyKey)).toEqual(saved)
  expect(h.writes).not.toContain(jsonKey)
})

test('a grouped first build rejects an omitted legacy agenda before spending the map call', async()=>{
  const rows = longRows()
  rows[rows.length-1] = {...rows.at(-1)!,content:rows.at(-1)!.content +
    '<internal_states><state:offscreen_agendas><ent_off><name>Iona</name><loc>Location unknown</loc></ent_off></state:offscreen_agendas></internal_states>'}
  const h = await harness(rows,{})
  const run = stagedFixture({respond:stage=>stage === 'simulation' ? {content:JSON.stringify(quiet)} : undefined})
  ;(globalThis as Bag).spindle.generate.rawStream = run.stream
  const failure = await h.run()
  expect(failure.status).toBe('error')
  expect(failure.message).toMatch(/Iona.*concrete place/)
  expect(run.seen.map(call => call.stage)).toEqual(['personal','simulation','simulation'])
  expect(run.seen[2].text).toMatch(/Diagnostic.*Iona/)
  expect(h.files.has(jsonKey)).toBe(false)
  expect(h.files.get(draftKey).steps.map((step:Bag) => step.id)).toEqual(['personal'])
})

test('grouped Rebuild revalidates a saved simulation step without rerunning personal', async()=>{
  const h = await harness(longRows(),{})
  const host = (globalThis as Bag).spindle
  host.generate.rawStream = stagedFixture({stopAt:'map'}).stream
  expect((await h.run('rebuild')).status).toBe('error')
  const step = h.files.get(draftKey).steps[1]
  const proposal = JSON.parse(step.output)
  proposal.statePatch.offscreen_agendas['Actor 1'].agenda = 'Now: TBD'
  step.output = JSON.stringify(proposal)
  const retry = stagedFixture()
  host.generate.rawStream = retry.stream
  expect((await h.run('rebuild')).status).toBe('ready')
  expect(retry.seen.map(call => call.stage)).toEqual(['simulation','map'])
})

test('Analyze rejects a historical place as the only current simulation and keeps the prior save', async()=>{
  const h = await harness([...old,msg('a2','assistant','The tide rises.')])
  h.result.next = {statePatch:{offscreen_agendas:{Iona:{loc:'Last known: Ferry workshop',agenda:'Now: Counting crates',why:'Now: Find the missing delivery'}}},mapPatch:{}}
  const result = await h.run()
  expect(result.status).toBe('error')
  expect(result.message).toMatch(/Iona.*concrete place/)
  expect(h.requests).toHaveLength(1)
  expect(h.files.has(jsonKey)).toBe(false)
})

test.each([
  ['loc', 'Unknown (not yet established)'],
  ['loc', 'Simulated: [Unknown]'],
  ['loc', 'Last known [not yet established]'],
  ['agenda', 'Now: N/A (off-screen)'],
  ['agenda', 'Now: N.A. [off-screen]'],
  ['agenda', 'Now: TBD [waiting for details].'],
  ['why', 'No information (off-screen)'],
  ['why', 'Motive: Unknown (off-screen)'],
  ['why', 'Reason: [Not specified] (off-screen)'],
])('Analyze rejects qualified %s placeholder %s without replacing the prior save', async(field, value)=>{
  const saved = legacy()
  const h = await harness([...old,msg('a2','assistant','The tide rises.')],{[legacyKey]:saved})
  const row = {loc:'North Pier',agenda:'Counting crates',why:'Reconcile the tally',[field]:value}
  h.result.next = {statePatch:{offscreen_agendas:{Iona:row}},mapPatch:{}}
  const result = await h.run('auto')
  expect(result.status).toBe('error')
  expect(result.message).toMatch(new RegExp(`Iona.*${field}`))
  expect(h.requests).toHaveLength(1)
  expect(h.files.has(jsonKey)).toBe(false)
  expect(h.files.get(legacyKey)).toEqual(saved)
})

test('Analyze accepts specific whereabouts, work and motives with qualifiers', async()=>{
  const h = await harness([...old,msg('a2','assistant','The tide rises.')])
  const loc = 'Simulated: North Pier (ferry workshop) [off-screen]'
  const agenda = 'Now: Working at the ferry workshop (off-screen)\nNext: Count crates [after sunset]'
  const why = 'Now: The brake slipped (last shift)\nNext: Reconcile the tally [before departure]'
  h.result.next = {statePatch:{offscreen_agendas:{Iona:{loc,agenda,why}}},mapPatch:{}}
  const result = await h.run('auto')
  expect(result.status).toBe('ready')
  expect(result.internalState.sections.offscreen_agendas).toContain(`<loc>${loc}</loc><agenda>${agenda}</agenda><why>${why}</why>`)
  expect(h.requests).toHaveLength(1)
})

test('direct edits can leave legacy holes alone but cannot create new incomplete rows', async()=>{
  const saved = legacy()
  Object.assign(saved.internalState.sections,{offscreen_agendas:'<state:offscreen_agendas><ent_off><name>Ada</name></ent_off></state:offscreen_agendas>'})
  const h = await harness([...old],{[legacyKey]:saved})
  h.result.next = {statePatch:{offscreen_agendas:{Ben:{end:'Missing: No evidence'}}},mapPatch:{}}
  expect((await h.run('edit','Correct Ben.')).status).toBe('error')
  h.result.next = {statePatch:{offscreen_agendas:{Ben:{end:'Missing: Swept away in the pier collapse'}}},mapPatch:{}}
  expect((await h.run('edit','Record the collapse.')).status).toBe('ready')
})

test('swiping a legacy offset counter preserves the turn even without a previous checkpoint', async()=>{
  const rows = [...old]
  const h = await harness(rows)
  rows[1] = {...rows[1],swipe_id:1,content:'An alternate ending.'}
  expect((await h.run()).internalState.sections.world).toContain('<ct>28</ct>')
  expect(h.requests).toHaveLength(1)
  rows.push(msg('a2','assistant','The next turn.'))
  expect((await h.run()).internalState.sections.world).toContain('<ct>29</ct>')
})

test('missing model counter is seeded from visible replies and advances on the next committed turn', async()=>{
  const rows = [...old,msg('hidden-ct','assistant','Hidden.',true),msg('u2','user','Continue.'),msg('a2','assistant','Morning.')]
  const h = await harness(rows,{})
  h.result.next = {statePatch:{world:{fields:{time:'Morning'}}},mapPatch:{}}
  expect((await h.run('rebuild')).internalState.sections.world).toContain('<ct>2</ct>')
  rows.push(msg('a3','assistant','Later.'))
  h.result.next = quiet
  expect((await h.run()).internalState.sections.world).toContain('<ct>3</ct>')
  expect(h.requests).toHaveLength(2)
})

test('large Rebuild reloads over 75,000 characters from three calls with the full visible source', async()=>{
  const rows = longRows()
  rows.splice(3,0,msg('hidden','assistant','HiddenBranchMarker',true),msg('system','system','SystemOnlyMarker'))
  const h = await harness(rows, {})
  const fixture = stagedFixture()
  ;(globalThis as Bag).spindle.generate.rawStream = fixture.stream
  const result = await h.run('rebuild')
  expect(fixture.seen.map(call => call.stage)).toEqual(groupedStages)
  expect(fixture.seen.filter(call=>call.text.includes('Kishōtenketsu')).map(call=>call.stage)).toEqual(['simulation'])
  expect(result.status).toBe('ready')
  const visible = rows.filter(row => !row.hidden && row.role !== 'system')
  for (const {text,output} of fixture.seen) {
    expect(output).toBeGreaterThan(0)
    expect(output).toBeLessThanOrEqual(16_384)
    let end = 0
    for (const row of visible) {
      const content = row.content.trim()
      const index = text.indexOf(content,end)
      expect(index).toBeGreaterThanOrEqual(end)
      end = index + content.length
    }
    for (const marker of ['CardOnlyMarker','PersonaOnlyMarker','LoreOnlyMarker']) expect(text).toContain(marker)
    expect(text).not.toMatch(/HiddenBranchMarker|SystemOnlyMarker/)
  }
  expect(h.writes.filter(key => key === jsonKey)).toEqual([jsonKey])
  expect(h.files.has(draftKey)).toBe(false)
  const restarted = await harness(rows, Object.fromEntries(h.files))
  const loaded = await restarted.init()
  expect(loaded.internalState.sections).toEqual(result.internalState.sections)
  const sections = loaded.internalState.sections
  expect(Object.values<string>(sections).join('').length).toBeGreaterThan(75_000)
  for (const [key,marker] of Object.entries({entity_state:'Profile 35.', thoughts:'Catch the tide.', entityMem:'Memory 35.',
    dam:'Help the crew', pair:'WARM', inv:'Brass compass', world:'North Dock', onscreen:'Ferry Captain',
    offscreen_agendas:'Agenda 35.', locations:'Reed Bank', reputation:'Trusted', tracks:'The crossing',
    arc:'Return to the docks', leads:'Visit port', chekhov:'Letter', story_notes:'Find the ferry', notebook:'Tide out', vent:'Stand by'})) {
    expect(sections[key]).toContain(marker)
  }
  expect(sections.thoughts).not.toContain('Actor 35')
  expect(loaded.state.maps.local.tiles[0].id).toBe('pier')
  expect(loaded.state.maps.region.tiles[0].id).toBe('bank')
  expect(loaded.state.maps.world.tiles[0].id).toBe('delta')
  expect(loaded.state.chartedZones[0].id).toBe('north-dock')
})

test('Analyze ingests a revealed Ledger and saves each new total instead of applying transactions again', async()=>{
  const rows = [...old, msg('a2','assistant',`The gate opens. ${revealedLedger}`)]
  const h = await harness(rows)
  const first = await h.run('auto')
  expect(first.status).toBe('ready')
  expect(first.internalState.ledger).toBe(revealedLedger)
  expect(h.files.get(jsonKey).previousTurn.internalState.ledger).toBeUndefined()
  expect(h.requests).toHaveLength(1)
  const prompt = await h.rp()
  expect(prompt.breakdown.map((entry:Bag)=>entry.name)).toContain('LumiAtlas committed Ledger context')
  expect(prompt.breakdown.map((entry:Bag)=>entry.name)).toContain('LumiAtlas scene brief')
  const text = prompt.messages.map((m:Bag)=>m.content).join('\n')
  expect(text).toContain('12/50')
  expect(text).toContain('ct: "29"')
  expect(text).not.toContain('+2 EXP already applied')
  const updatedLedger = revealedLedger.replace('12/50','15/50').replace('+2 EXP','+3 EXP')
  rows.push(msg('a3','assistant',`The test ends. ${updatedLedger}`))
  expect((await h.run('auto')).internalState.ledger).toBe(updatedLedger)
  expect(h.requests).toHaveLength(2)
  const resumed = await harness(rows,Object.fromEntries(h.files))
  const resumedText = JSON.stringify((await resumed.rp()).messages)
  expect(resumedText).toContain('15/50')
  expect(resumedText).not.toContain('12/50')
  rows.push(msg('a4','assistant','The gate closes.'))
  expect((await resumed.run('auto')).internalState.ledger).toBe(updatedLedger)
  expect(resumed.requests).toHaveLength(1)
})

test('same-reply Analyze backfills a missed reveal without a model, configuration, or turn change', async()=>{
  const rows = [old[0],{...old[1],content:`${old[1].content} ${revealedLedger}`}]
  const saved = legacy()
  saved.sourceRevision.content = rows[1].content
  const h = await harness(rows,{[legacyKey]:saved})
  ;(globalThis as Bag).spindle.connections.list = async () => []
  const fixed = await h.run()
  expect(fixed.status).toBe('ready')
  expect(fixed.internalState.ledger).toBe(revealedLedger)
  expect(fixed.internalState.sections).toEqual(saved.internalState.sections)
  expect(fixed.state).toEqual(saved.state)
  expect(h.files.get(jsonKey).sourceRevision).toEqual(saved.sourceRevision)
  expect(h.files.get(jsonKey).internalState.ledger).toBe(revealedLedger)
  expect(h.files.get(legacyKey)).toEqual(saved)
  expect(h.requests).toHaveLength(0)
  expect((await h.run()).internalState.ledger).toBe(revealedLedger)
  expect(h.writes.filter(path=>path===jsonKey)).toHaveLength(1)
})

test('same-reply Analyze finds a missed reveal even outside the ordinary message window', async()=>{
  const rows = [...old, msg('reveal','assistant',`First reveal. ${revealedLedger}`), ...longRows()]
  const saved = legacy()
  const last = rows.at(-1)!
  saved.state.analyzedMessageId = last.id
  saved.sourceRevision = {...saved.sourceRevision,id:last.id,content:last.content}
  const h = await harness(rows,{[legacyKey]:saved})
  const status = await h.run()
  expect(status.internalState.ledger).toBe(revealedLedger)
  expect(h.requests).toHaveLength(0)
})

test('a Ledger update pending at publication cannot save rewards from a replaced swipe', async()=>{
  const rows = [...old,msg('a2','assistant',`Open the gate. ${revealedLedger}`)]
  const h = await harness(rows)
  h.result.duringSave = key => {
    if (key !== jsonKey) return
    h.result.duringSave = undefined
    rows[2] = {...rows[2],swipe_id:1,content:'The gate stays closed.'}
  }
  await h.send({type:'analyze',mode:'update',chatId:chat})
  await h.until(()=>h.notices.some(n=>n.status==='idle' && /changed while saving/.test(n.message)))
  expect(h.files.has(jsonKey)).toBe(false)
  expect(h.files.has(commitKey)).toBe(false)
  expect(h.notices.some(n=>n.status==='ready')).toBe(false)
  expect((await h.run()).internalState.ledger).toBeUndefined()
  expect(h.requests).toHaveLength(2)
})

test('a later append during Ledger publication does not invalidate the completed source', async()=>{
  const rows = [...longRows(),...old,msg('a2','assistant',`Open the gate. ${revealedLedger}`)]
  const h = await harness(rows)
  h.result.duringSave = key => {
    if (key !== jsonKey) return
    h.result.duringSave = undefined
    rows.push(msg('u3','user','I look at the water.'))
  }
  const {status,internalState} = await h.run()
  expect(status).toBe('ready')
  expect(internalState.ledger).toBe(revealedLedger)
  expect(h.files.get(jsonKey).sourceRevision.id).toBe('a2')
  expect(h.requests).toHaveLength(1)
})

test.each(['unchanged Ledger','no Ledger'])('Analyze rolls back a reply replaced during publication with %s', async(kind)=>{
  const active = kind === 'unchanged Ledger' ? revealedLedger : ''
  const rows = [...old,msg('a2','assistant',`Open the gate. ${active}`)]
  const h = await harness(rows)
  expect((await h.run()).status).toBe('ready')
  const before = structuredClone(h.files.get(jsonKey))
  const next = msg('a3','assistant',`Continue along the pier. ${active}`)
  rows.push(next)
  const earned = active ? active.replace('12/50','17/50') : ''
  h.result.duringSave = key => {
    if (key !== jsonKey) return
    h.result.duringSave = undefined
    rows[3] = {...next,swipe_id:1,content:`Take the path above the pier. ${earned}`}
  }
  const from = h.notices.length
  await h.send({type:'analyze',mode:'update',chatId:chat})
  await h.until(()=>h.notices.slice(from).some(n=>['ready','error','stale'].includes(n.status) || n.status==='idle' && /changed while saving/.test(n.message)))
  expect(h.notices.at(-1)).toMatchObject({status:'idle',message:expect.stringContaining('changed while saving')})
  expect(h.files.get(jsonKey)).toEqual(before)
  expect(h.files.has(commitKey)).toBe(false)
  const resumed = await harness(rows,Object.fromEntries(h.files))
  expect((await resumed.init()).state.analyzedMessageId).toBe('a2')
  const retry = await resumed.run()
  expect(retry.status).toBe('ready')
  expect(retry.internalState.ledger).toBe(earned || undefined)
  expect(resumed.files.get(jsonKey).sourceRevision.swipe_id).toBe(1)
  expect(h.requests).toHaveLength(2)
  expect(resumed.requests).toHaveLength(1)
})

test('latest swipe replaces Ledger totals or restores the pre-reply Ledger, without another audit', async()=>{
  const rows = [...old,msg('a2','assistant',`Open the gate. ${revealedLedger}`)]
  const h = await harness(rows)
  expect((await h.run()).internalState.ledger).toBe(revealedLedger)
  const earned = revealedLedger.replace('12/50','17/50')
  rows.push(msg('a3','assistant',`Clear the trial. ${earned}`))
  expect((await h.run()).internalState.ledger).toBe(earned)
  const regenerated = JSON.stringify(await h.rp({generationType:'regenerate',excludeMessageId:'a3'}))
  expect(regenerated).toContain('12/50')
  expect(regenerated).not.toContain('17/50')
  rows[3] = {...rows[3], swipe_id:1, content:'Leave the trial for tomorrow.'}
  expect(JSON.stringify(await h.rp())).not.toContain('17/50')
  expect((await h.run()).internalState.ledger).toBe(revealedLedger)
  expect(h.requests).toHaveLength(3)
})

test('swiping away the awakening does not reveal the Ledger on the new ending', async()=>{
  const rows = [...old,msg('a2','assistant',`Open the gate. ${revealedLedger}`)]
  const h = await harness(rows)
  expect((await h.run()).internalState.ledger).toBe(revealedLedger)
  rows[2] = {...rows[2],swipe_id:1,content:'Leave the gate closed.'}
  const revised = await h.run()
  expect(revised.status).toBe('ready')
  expect(revised.internalState.ledger).toBeUndefined()
  const resumed = await harness(rows,Object.fromEntries(h.files))
  expect((await resumed.init()).internalState.ledger).toBeUndefined()
  expect(JSON.stringify(await resumed.rp())).not.toContain('LumiAtlas committed Ledger context')
})

test.each(['dormant','malformed'])('Analyze does not continue to show an old reveal over a newer %s reply', async(kind)=>{
  const rows = [...old,msg('a2','assistant',`Open the gate. ${revealedLedger}`)]
  const h = await harness(rows)
  expect((await h.run()).internalState.ledger).toBe(revealedLedger)
  const next = kind==='dormant' ? revealedLedger.replace('REVEALED','DORMANT') : revealedLedger.replace('</details>','')
  rows.push(msg('a3','assistant',`Next. ${next}`))
  expect((await h.run()).internalState.ledger).toBe(kind==='dormant' ? next : undefined)
  expect(JSON.stringify(await h.rp())).not.toContain('12/50')
  expect(h.requests).toHaveLength(2)
})

test.each([
  ['absent',''],
  ['dormant',revealedLedger.replace('REVEALED','DORMANT')],
  ['comment only',revealedLedger.replace('<activation>REVEALED</activation>','<!-- <activation>REVEALED</activation> -->')],
  ['ambiguous',revealedLedger.replace('</activation>','</activation><activation>DORMANT</activation>')],
  ['revealed',revealedLedger],
])('small Rebuild resolves Ledger status (%s) without a model gating call', async(kind,ledger)=>{
  const rows = [old[0],{...old[1],content:`${old[1].content}\n${ledger}`}]
  const h = await harness(rows,{})
  const fixture = stagedFixture()
  ;(globalThis as Bag).spindle.generate.rawStream = fixture.stream
  const result = await h.run('rebuild')
  expect(fixture.seen.map(call => call.stage)).toEqual(kind === 'revealed' ? [...groupedStages,'ledger'] : ['compact'])
  expect(result.status).toBe('ready')
  if (kind === 'revealed') {
    expect(fixture.seen[3].text).toContain(revealedLedger)
    for (const {text} of fixture.seen.slice(0,3)) expect(text).not.toContain('12/50')
    const restarted = await harness(rows,Object.fromEntries(h.files))
    expect((await restarted.init()).internalState.ledger).toBe(revealedLedger)
  }
})

test.each(['still active','later dormant','later malformed'])('Ledger follows branch history across a newer state-only envelope: %s', async(kind)=>{
  const rows = [...old, msg('a2','assistant',`First reveal. ${revealedLedger}`)]
  if (kind === 'later dormant') rows.push(msg('a3','assistant',revealedLedger.replace('REVEALED','DORMANT')))
  if (kind === 'later malformed') rows.push(msg('a3','assistant',revealedLedger.replace('</details>','')))
  rows.push(msg('a4','assistant','The gate closes. <internal_states><state:world><time>Dusk</time></state:world></internal_states>'))
  const h = await harness(rows,{})
  const fixture = stagedFixture()
  ;(globalThis as Bag).spindle.generate.rawStream = fixture.stream
  expect((await h.run('rebuild')).status).toBe('ready')
  expect(fixture.seen.map(call => call.stage)).toEqual(kind === 'still active' ? [...groupedStages,'ledger'] : ['compact'])
})

test.each(['no assistant reply','unavailable connection'])('Rebuild makes zero transport calls with %s', async(reason)=>{
  const h = await harness(reason === 'no assistant reply' ? [old[0]] : [...old])
  if (reason === 'unavailable connection') (globalThis as Bag).spindle.connections.list = async () => []
  const result = await h.run('rebuild')
  expect(result.status).toBe('error')
  expect(result.message).toMatch(reason === 'no assistant reply' ? /no current assistant/i : /connection is unavailable/i)
  expect(h.requests).toHaveLength(0)
  expect(h.writes).toHaveLength(0)
})

test.each(['length','stop'])('incomplete initial JSON (%s) leaves three calls for grouped Rebuild', async(finish)=>{
  const h = await harness([...old], {})
  const fixture = stagedFixture({respond:stage => stage === 'compact' ? {content:'{"statePatch": {',finish_reason:finish} : undefined})
  ;(globalThis as Bag).spindle.generate.rawStream = fixture.stream
  const result = await h.run('rebuild')
  expect(fixture.seen.map(call => call.stage)).toEqual(['compact',...groupedStages])
  expect(result.status).toBe('ready')
  expect(h.writes.filter(key => key === jsonKey)).toEqual([jsonKey])
})

const invalidRegion = {statePatch:{},mapPatch:{region:{id:'river',name:'River',tiles:[{id:'bank',name:'Bank'}],roads:[{from:'bank',to:'missing'}]}}}

test.each(['rawStream','raw'])('compact fallback stops before a fifth %s call and keeps the saved Atlas', async(transport)=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{world:{fields:{time:'Morning'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const checkpoint = structuredClone(h.files.get(jsonKey))
  const fixture = stagedFixture({respond:(stage,attempt) => {
    if (stage === 'compact') return {content:'{',finish_reason:'length'}
    if (stage === 'map' && attempt === 1) return {content:JSON.stringify(invalidRegion)}
  }})
  const host = (globalThis as Bag).spindle
  host.generate = transport === 'raw' ? {raw:fixture.raw} : {rawStream:fixture.stream}
  const result = await h.run('rebuild')
  expect(fixture.seen.map(call => call.stage)).toEqual(['compact',...groupedStages])
  expect(result.status).toBe('error')
  expect(h.files.get(jsonKey)).toEqual(checkpoint)
  expect(h.writes.filter(key => key === jsonKey)).toEqual([jsonKey])
})

test.each(['corrected','empty'])('large Rebuild uses its fourth call for the rejected map (%s repair)', async(repair)=>{
  const h = await harness(longRows())
  const fixture = stagedFixture({respond:(stage,attempt) => {
    if (stage !== 'map') return
    if (attempt === 1) return {content:JSON.stringify(invalidRegion)}
    if (repair === 'empty') return {content:JSON.stringify(quiet)}
  }})
  ;(globalThis as Bag).spindle.generate.rawStream = fixture.stream
  const result = await h.run('rebuild')
  expect(fixture.seen.map(call => call.stage)).toEqual([...groupedStages,'map'])
  expect(fixture.seen[3].text).toContain('mapPatch.region')
  if (repair === 'corrected') {
    expect(result.status).toBe('ready')
    expect(result.state.maps.region.tiles[0].id).toBe('bank')
    expect(h.writes.filter(key => key === jsonKey)).toEqual([jsonKey])
  } else {
    expect(result.status).toBe('error')
    expect(result.message).toContain('mapPatch.region')
    expect(h.writes).not.toContain(jsonKey)
    expect(h.files.get(legacyKey)).toEqual(legacy())
    expect(h.files.has(draftKey)).toBe(true)
  }
})

test('a failed Rebuild publish move leaves the existing Atlas file intact', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{world:{fields:{time:'Dusk'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const saved = structuredClone(h.files.get(jsonKey))
  const storage = (globalThis as Bag).spindle.userStorage
  let moves = 0
  storage.move = async (from:string, to:string, user:string) => {
    if (to !== jsonKey) { h.files.set(to,h.files.get(from)); h.files.delete(from); return }
    expect(from).toBe(`${jsonKey}.pending`)
    expect(to).toBe(jsonKey)
    expect(user).toBe(uid)
    expect(h.files.get(from)).not.toEqual(saved)
    moves++
    throw new Error('Simulated rename failure')
  }
  h.result.next = {statePatch:{world:{fields:{time:'Morning'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('error')
  expect(moves).toBe(1)
  expect(h.files.get(jsonKey)).toEqual(saved)
  expect(h.files.has(`${jsonKey}.pending`)).toBe(false)
})

test('Rebuild rolls back if the selected reply changes during the final write', async()=>{
  const rows = [...old]
  const h = await harness(rows,{})
  h.result.next = {statePatch:{world:{fields:{time:'Dusk'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const saved = structuredClone(h.files.get(jsonKey))
  h.result.next = {statePatch:{world:{fields:{time:'Morning'}}},mapPatch:{}}
  h.result.duringSave = path => {
    if (path !== jsonKey) return
    h.result.duringSave = undefined
    rows[1] = {...rows[1],swipe_id:1,content:'A different ending.'}
  }
  const start = h.notices.length
  await h.send({type:'analyze',chatId:chat,mode:'rebuild'})
  await h.until(() => h.notices.slice(start).some(n => ['idle','error','ready','stale'].includes(n.status)))
  expect(h.notices.slice(start).some(n => n.status === 'ready')).toBe(false)
  expect(h.files.get(jsonKey)).toEqual(saved)
})

test('Rebuild restores the last save if a swipe arrives while closing its commit journal', async()=>{
  const rows = [...old]
  const h = await harness(rows,{})
  h.result.next = {statePatch:{world:{fields:{time:'Dusk'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  await h.send({type:'set_chat_config',chatId:chat,autoUpdate:false})
  const saved = structuredClone(h.files.get(jsonKey))
  const original = rows[1]
  rows[1] = {...original,swipe_id:1,content:'A different ending.'}
  h.result.next = {statePatch:{world:{fields:{time:'Morning'}}},mapPatch:{}}
  const storage = (globalThis as Bag).spindle.userStorage
  const del = storage.delete
  storage.delete = async (path:string) => {
    if (path === commitKey && rows[1].swipe_id === 1) {
      rows[1] = original
      h.event('MESSAGE_SWIPED',{action:'navigated',message:original})
    }
    await del(path)
  }
  const start = h.notices.length
  await h.send({type:'analyze',chatId:chat,mode:'rebuild'})
  await h.until(() => h.notices.slice(start).some(n => ['idle','error','ready','stale'].includes(n.status)))
  expect(h.notices.slice(start).some(n => n.message?.startsWith('Atlas built'))).toBe(false)
  expect(h.files.get(jsonKey)).toEqual(saved)
  const restarted = await harness(rows,Object.fromEntries(h.files))
  expect((await restarted.init()).state.stale).toBe(false)
})

test('a failed rollback is recovered on reload before the candidate can be read', async()=>{
  const rows = [...old]
  const h = await harness(rows,{})
  h.result.next = {statePatch:{world:{fields:{time:'Dusk'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const saved = structuredClone(h.files.get(jsonKey))
  const storage = (globalThis as Bag).spindle.userStorage
  let attemptedRollback = false
  storage.move = async (from:string,to:string) => {
    if (to === jsonKey && rows[1].swipe_id === 1) { attemptedRollback = true; throw new Error('Fixture rollback failure') }
    h.files.set(to,h.files.get(from)); h.files.delete(from)
    if (to === jsonKey) rows[1] = {...rows[1],swipe_id:1,content:'A different ending.'}
  }
  h.result.next = {statePatch:{world:{fields:{time:'Morning'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('error')
  expect(attemptedRollback).toBe(true)
  expect(h.files.get(jsonKey)).not.toEqual(saved)
  expect(h.files.get(commitKey)?.before).toEqual(saved)
  const interrupted = Object.fromEntries(h.files)
  const restarted = await harness(rows,interrupted)
  const loaded = await restarted.init()
  expect(loaded.internalState.sections.world).toContain('<time>Dusk</time>')
  expect(restarted.files.get(jsonKey)).toEqual(saved)
  expect(restarted.files.has(commitKey)).toBe(false)

  // A pending marker does not authorize overwriting a different disk record.
  const unrelated = {...saved, state:{...saved.state, updatedAt:'2026-01-01T00:00:00.000Z'}}
  const changed = await harness(rows,{...interrupted,[jsonKey]:unrelated})
  await changed.init()
  expect(changed.notices.at(-1)?.message).toContain('changed outside the pending commit')
  expect(changed.files.get(jsonKey)).toEqual(unrelated)
  expect(changed.files.has(commitKey)).toBe(true)
})

test('a compact repair that exceeds the output limit does not discard its validated siblings', async()=>{
  const h = await harness([...old])
  h.result.next = {statePatch:{world:{fields:{time:'Dusk'}},story_notes:{wrong:'repair this'}},mapPatch:{}}
  const host = (globalThis as Bag).spindle
  const compact = host.generate.rawStream
  const staged = stagedFixture()
  host.generate.rawStream = async function* (request: Bag) {
    if (rebuildStage(request) !== 'compact') yield* staged.stream(request)
    else if (request.messages[1].content.includes('CORRECTION:')) yield {type:'done',content:'{',finish_reason:'length'}
    else yield* compact(request)
  }
  expect((await h.run('rebuild')).status).toBe('error')
  expect(staged.seen).toHaveLength(0)
  expect(h.files.has(jsonKey)).toBe(false)
  expect(h.files.get(legacyKey)).toEqual(legacy())
})

test('large Rebuild resumes only unfinished stages after restart without touching the checkpoint', async()=>{
  const rows = longRows()
  const initial = await harness(rows)
  const first = stagedFixture({stopAt:'map'})
  ;(globalThis as Bag).spindle.generate.rawStream = first.stream
  const error = await initial.run('rebuild')
  expect(error.status).toBe('error')
  expect(error.message).toContain('map')
  expect(initial.writes).not.toContain(jsonKey)
  expect(initial.files.has(draftKey)).toBe(true)
  const restarted = await harness(rows, Object.fromEntries(initial.files))
  const second = stagedFixture()
  ;(globalThis as Bag).spindle.generate.rawStream = second.stream
  expect((await restarted.run('rebuild')).status).toBe('ready')
  expect(second.seen.map(call => call.stage)).toEqual(['map'])
  expect((await restarted.init()).internalState.sections.entityMem).toContain('Memory 35.')
  expect(restarted.files.has(draftKey)).toBe(false)
})

test.each(['endpoint', 'reasoning', 'provider settings'])('large Rebuild does not reuse a draft when the same profile changes %s', async(change)=>{
  const rows = longRows()
  const connection = {id:'selected',name:'Chosen connection',model:'fixture-model',provider:'fixture',
    api_url:'https://first.example.invalid/v1',updated_at:1,reasoning_bindings:{settings:{apiReasoning:true,reasoningEffort:'low'}},metadata:{thinkingBudget:128}}
  const initial = await harness(rows)
  const firstHost = (globalThis as Bag).spindle
  firstHost.connections.list = async () => [connection]
  firstHost.generate.rawStream = stagedFixture({stopAt:'map'}).stream
  expect((await initial.run('rebuild')).status).toBe('error')
  expect(initial.files.has(draftKey)).toBe(true)
  const resumed = await harness(rows,Object.fromEntries(initial.files))
  const next = (globalThis as Bag).spindle
  next.connections.list = async () => [{...connection,
    ...(change === 'endpoint' ? {api_url:'https://first.example.invalid/other-route'}
      : change === 'reasoning' ? {reasoning_bindings:{settings:{apiReasoning:true,reasoningEffort:'high'}}} : {metadata:{thinkingBudget:512}})}]
  const fixture = stagedFixture()
  next.generate.rawStream = fixture.stream
  expect((await resumed.run('rebuild')).status).toBe('ready')
  expect(fixture.seen[0].stage).toBe('personal')
  expect((await resumed.init()).connections).toEqual([{id:'selected',name:'Chosen connection',model:'fixture-model',provider:'fixture'}])
})

test.each(['inherit','off'])('unbound Rebuild reasoning: %s determines whether a draft can resume', async(mode)=>{
  const rows = longRows()
  const initial = await harness(rows)
  const host = (globalThis as Bag).spindle
  const list = async () => [{id:'selected',name:'Chosen connection',model:'fixture-model',provider:'fixture',
    api_url:'https://fixture.example.invalid/v1',updated_at:1,reasoning_bindings:null}]
  host.connections.list = list
  await initial.send({type:'set_reasoning_mode',reasoningMode:mode})
  host.generate.rawStream = stagedFixture({stopAt:'map'}).stream
  expect((await initial.run('rebuild')).status).toBe('error')
  expect(initial.files.has(draftKey)).toBe(mode === 'off')
  const restarted = await harness(rows,Object.fromEntries(initial.files))
  const next = (globalThis as Bag).spindle
  next.connections.list = list
  await restarted.send({type:'set_reasoning_mode',reasoningMode:mode})
  const fixture = stagedFixture()
  next.generate.rawStream = fixture.stream
  expect((await restarted.run('rebuild')).status).toBe('ready')
  expect(fixture.seen[0].stage).toBe(mode === 'off' ? 'map' : 'personal')
})

test('Rebuild reads the current connection after fetching story background', async()=>{
  const rows = longRows()
  const initial = await harness(rows)
  const original = (globalThis as Bag).spindle
  original.generate.rawStream = stagedFixture({stopAt:'map'}).stream
  expect((await initial.run('rebuild')).status).toBe('error')
  expect(initial.files.has(draftKey)).toBe(true)
  const h = await harness(rows,Object.fromEntries(initial.files))
  const host = (globalThis as Bag).spindle
  const list = host.connections.list
  let changed = false
  host.connections.list = async () => (await list()).map((profile:Bag) => changed
    ? {...profile,api_url:'https://fixture.example.invalid/changed',updated_at:2} : profile)
  const character = host.characters.get
  host.characters.get = async () => { changed = true; return character() }
  const fixture = stagedFixture()
  host.generate.rawStream = fixture.stream
  expect((await h.run('rebuild')).status).toBe('ready')
  expect(fixture.seen[0].stage).toBe('personal')
})

test('Rebuild discards an in-flight stage if the host changes the connection during generation', async()=>{
  const h = await harness(longRows())
  const host = (globalThis as Bag).spindle
  const list = host.connections.list
  let changed = false
  host.connections.list = async () => (await list()).map((profile:Bag) => changed
    ? {...profile,api_url:'https://fixture.example.invalid/changed',updated_at:2} : profile)
  const fixture = stagedFixture()
  host.generate.rawStream = async function* (request: Bag) {
    if (rebuildStage(request) === 'map') changed = true
    yield* fixture.stream(request)
  }
  const status = await h.run('rebuild')
  expect(status.status).toBe('error')
  expect(status.message).toContain('connection changed during reconstruction')
  expect(h.files.get(draftKey).steps.some((step:Bag) => step.id === 'map')).toBe(false)
  expect(h.files.has(jsonKey)).toBe(false)
  expect(h.files.get(legacyKey)).toEqual(legacy())
})

test('large Rebuild does not resume a draft from a different selected reply', async()=>{
  const rows = longRows()
  const initial = await harness(rows)
  ;(globalThis as Bag).spindle.generate.rawStream = stagedFixture({stopAt:'map'}).stream
  expect((await initial.run('rebuild')).status).toBe('error')
  rows[71] = {...rows[71], swipe_id:1, content:'A different ending.'}
  const restarted = await harness(rows, Object.fromEntries(initial.files))
  const second = stagedFixture()
  ;(globalThis as Bag).spindle.generate.rawStream = second.stream
  expect((await restarted.run('rebuild')).status).toBe('ready')
  expect(second.seen[0].stage).toBe('personal')
  expect(restarted.files.get(jsonKey).sourceRevision.swipe_id).toBe(1)
})

test('Rebuild restores ahead-of-play maps for Analyze and limits RP to nearby routes', async()=>{
  const rows = [...old]
  const h = await harness(rows,{})
  h.result.next = {statePatch:{world:{fields:{loc:'Night City'}}},mapPatch:{
    region:{id:'night_city',name:'Night City',tiles:[{id:'santo_domingo',name:'Santo Domingo',status:'known'},{id:'badlands',name:'Badlands',status:'known'}],roads:[{from:'santo_domingo',to:'badlands',basis:'charted'}]},
    localZones:[{id:'apartment_building',name:'Apartment Building',tiles:[{id:'lobby',name:'Lobby'},{id:'landing',name:'Landing',floor:2}],roads:[{from:'lobby',to:'landing',kind:'stairs'}]}],
  }}
  expect((await h.run('rebuild')).status).toBe('ready')
  const restored = await harness(rows,Object.fromEntries(h.files))
  expect((await restored.init()).state.chartedZones[0].currentTileId).toBeNull()
  expect(JSON.stringify(await restored.rp())).not.toContain('Badlands')
  rows.push(msg('u2','user','I head home.'),msg('a2','assistant','You step into the apartment lobby.'))
  restored.result.next = {statePatch:{},mapPatch:{local:{id:'apartment_building',currentTileId:'lobby'}}}
  const entered = await restored.run()
  expect(entered.status).toBe('ready')
  expect(entered.state.maps.local.currentTileId).toBe('lobby')
  expect(JSON.stringify(await restored.rp())).toContain('Landing')
  expect(entered.state.maps.local.tiles.map((t: Bag)=>t.id)).toEqual(['lobby','landing'])
  expect(restored.requests).toHaveLength(1)
  expect(restored.bgReads).toEqual([])
  expect(JSON.parse(restored.requests[0].messages[1].content).atlas.chartedZones[0].id).toBe('apartment_building')
})

test('Rebuild and Analyze accept location records with explicit types and text lists', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{locations:[
    {id:'dock',type:'rendered',name:'North Dock',features:['Crane','Ramp'],exits:['River Walk']},
    {id:'inn',type:'loc_load',fields:{name:'The Inn',map_id:'town'}},
  ]},mapPatch:{}}
  const seeded = await h.run('rebuild')
  expect(seeded.status).toBe('ready')
  expect(h.requests).toHaveLength(1)
  expect(seeded.internalState.sections.locations).toContain('<features>Crane; Ramp</features>')
  expect(seeded.internalState.sections.locations).toContain('<loc_load><id>inn</id><name>The Inn</name>')
  h.rows.push(msg('u2','user','I look.'),msg('a2','assistant','The ramp is closed.'))
  h.result.next = {statePatch:{locations:{loc_rend:[{id:'dock',features:['Crane','Closed ramp']}]}},mapPatch:{}}
  const updated = await h.run()
  expect(updated.status).toBe('ready')
  expect(updated.internalState.sections.locations).toContain('<id>dock</id><name>North Dock</name><features>Crane; Closed ramp</features><exits>River Walk</exits>')
  expect(updated.internalState.sections.locations).toContain('<id>inn</id>')
})

test('Rebuild repairs a rejected model response once on the same connection', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{locations:[{id:'dock',type:'unsupported',name:'North Dock'}]},mapPatch:{}}
  h.result.during = () => {
    if (h.requests.length === 2) h.result.next = {statePatch:{locations:{loc_rend:{dock:{name:'North Dock'}}}},mapPatch:{}}
  }
  const status = await h.run('rebuild')
  expect(status.status).toBe('ready')
  expect(h.requests).toHaveLength(2)
  expect(h.requests[1].connection_id).toBe(h.requests[0].connection_id)
  expect(h.requests[1].messages[1].content).toContain('locations[0].type')
  expect(status.internalState.sections.locations).toContain('<name>North Dock</name>')
  expect(h.writes.filter(key => !key.includes('/rebuild-commits/'))).toEqual([jsonKey])
})

test('an empty first Rebuild proposal cannot overwrite a populated checkpoint', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{locations:{loc_rend:{dock:{name:'North Dock'}}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const saved = structuredClone(h.files.get(jsonKey))
  h.result.next = {statePatch:{locations:[]},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('error')
  expect(h.files.get(jsonKey)).toEqual(saved)
  expect(h.writes.filter(key => !key.includes('/rebuild-commits/'))).toEqual([jsonKey])
})

test('a Rebuild retry cannot erase valid world state or legacy XML locations', async()=>{
  const h = await harness([...old], {})
  const locations = '<state:locations><loc_rend><id>dock</id><name>North Dock</name></loc_rend></state:locations>'
  h.result.next = {statePatch:{world:{fields:{time:'Dusk'}},locations,story_notes:{wrong:'fix me'}},mapPatch:{}}
  h.result.during = () => {
    if (h.requests.length === 2) h.result.next = {statePatch:{world:{fields:{}},locations:{},story_notes:{fields:{threads:'Find the ferry'}}},mapPatch:{}}
  }
  const status = await h.run('rebuild')
  expect(status.status).toBe('ready')
  expect(h.requests).toHaveLength(2)
  const restored = await harness([...old], Object.fromEntries(h.files))
  const state = (await restored.init()).internalState
  expect(state.sections.world).toContain('<time>Dusk</time>')
  expect(state.sections.locations).toBe(locations)
  expect(state.sections.story_notes).toContain('Find the ferry')
})

test('Rebuild keeps a validated map when the location-only repair omits it', async()=>{
  const h = await harness([...old], {})
  const maps = {local:{id:'dock',name:'North Dock',tiles:[{id:'ramp',name:'Ramp'}]}}
  const repaired = {locations:{loc_rend:{dock:{name:'North Dock'}}}}
  h.result.next = {statePatch:repaired,mapPatch:maps}
  expect((await h.run('rebuild')).status).toBe('ready')
  h.result.next = {statePatch:{locations:[{id:'dock',type:'unsupported'}]},mapPatch:maps}
  h.result.during = () => {
    if (h.requests.length === 3) h.result.next = {statePatch:repaired,mapPatch:{local:{}}}
  }
  const saved = await h.run('rebuild')
  expect(saved.status).toBe('ready')
  expect(saved.state.maps.local.tiles.map((t:Bag) => t.id)).toEqual(['ramp'])
  expect(h.requests[2].messages[1].content).toContain('return a patch for statePatch.locations only')
  expect(h.writes.filter(key => !key.includes('/rebuild-commits/'))).toEqual([jsonKey,jsonKey])
})

test('Rebuild rejects a retry that keeps other state but silently empties locations', async()=>{
  const h = await harness([...old], {})
  const world = {fields:{time:'Dusk'}}
  h.result.next = {statePatch:{world,locations:[{id:'dock',type:'unsupported',name:'North Dock'}]},mapPatch:{}}
  h.result.during = () => {
    if (h.requests.length === 2) h.result.next = {statePatch:{world,locations:{}},mapPatch:{}}
  }
  const failed = await h.run('rebuild')
  expect(failed.status).toBe('error')
  expect(failed.message).toContain('statePatch.locations')
  expect(h.writes).toEqual([])
})

test('Rebuild does not replace a checkpoint with an empty retry that repeats the same keys', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{locations:{loc_rend:{dock:{name:'North Dock'}}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const saved = structuredClone(h.files.get(jsonKey))
  h.result.next = {statePatch:{locations:[{id:'dock',type:'unsupported'}]},mapPatch:{}}
  h.result.during = () => {
    if (h.requests.length === 3) h.result.next = {statePatch:{locations:{}},mapPatch:{}}
  }
  const failed = await h.run('rebuild')
  expect(failed.status).toBe('error')
  expect(failed.message).toMatch(/emptied statePatch\.locations|empty reconstruction/)
  expect(h.requests).toHaveLength(3)
  expect(h.files.get(jsonKey)).toEqual(saved)
  expect(h.writes.filter(key => !key.includes('/rebuild-commits/'))).toEqual([jsonKey])
})

test('Rebuild commits the compatible zone but leaves the checkpoint intact if a later plan is invalid', async()=>{
  const h = await harness([...old],{})
  const zone = {id:'market-studio',name:'Market Studio',scale:'local',currentTileId:null,activeFloor:0,
    tiles:[{id:'market-front',name:'Front',kind:'building entrance'},{id:'market-room',name:'Workroom',kind:'work bay',pins:[{name:'Custodian',presence:'simulated'}]}],
    roads:[{from:'market-front',to:'market-room',kind:'staff door'}]}
  h.result.next = {statePatch:{world:{fields:{time:'Evening'}}},mapPatch:{localZones:[zone]}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const checkpoint = structuredClone(h.files.get(jsonKey))
  expect(checkpoint.state.chartedZones[0].roads[0]).toMatchObject({kind:'door',label:'staff door'})
  expect(checkpoint.state.chartedZones[0].tiles.map((tile: Bag) => tile.kind)).toEqual(['exit','other'])
  expect(h.requests[0].messages[1].content).toContain('Tile kind must be one of room, hallway')
  expect(checkpoint.state.chartedZones[0].tiles[1].pins[0]).toMatchObject({id:'custodian',presence:'simulated'})
  h.result.next = {statePatch:{world:{fields:{time:'Morning'}}},mapPatch:{localZones:[{...zone,roads:[{from:'market-front',to:'missing',kind:'walk'}]}]}}
  const failed = await h.run('rebuild')
  expect(failed.status).toBe('error')
  expect(failed.message).toContain('mapPatch.localZones[0].roads[0] (missing)')
  expect(h.files.get(jsonKey)).toEqual(checkpoint)
  expect(h.writes.filter(key => key === jsonKey)).toHaveLength(1)
})

test('Rebuild, Analyze and swipe replay share structured inventory without writing the transcript', async()=>{
  const rows = [...old]
  const h = await harness(rows,{})
  h.result.next = {statePatch:{inv:{items:{tonic:{name:'Bitter tonic',quantity:'3'}},wallet:{Crowns:'40'}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  expect(h.requests[0].messages[1].content).toContain('"wallet":{"Crowns":"40"}')
  rows.push(msg('u2','user','I use one tonic.'),msg('a2','assistant','You use one dose.'))
  h.result.next = {statePatch:{inv:{items:{tonic:{quantity:'2'}},wallet:{Crowns:'33'}}},mapPatch:{}}
  const used = await h.run()
  expect(used.status).toBe('ready')
  expect(used.state.lastTurnChanges).toContain('Bitter tonic: ×3 → ×2')
  expect(used.state.lastTurnChanges).toContain('Crowns: 40 → 33')
  const itemBrief = (await h.rp({},'I check my Bitter tonic.')).messages.at(-1).content
  expect(itemBrief).toContain('Bitter tonic')
  expect(itemBrief).toContain('"quantity":"2"')
  const restored = await harness(rows,Object.fromEntries(h.files))
  rows[3] = {...rows[3],swipe_id:1,content:'The tonic stays unopened.'}
  restored.result.next = quiet
  const kept = await restored.run()
  expect(kept.status).toBe('ready')
  expect(kept.internalState.sections.inv).toContain('<quantity>3</quantity>')
  expect(kept.internalState.sections.inv).toContain('<amount>40</amount>')
  expect(restored.requests).toHaveLength(1)
})

test('an invalid inventory edit leaves the entire saved turn untouched', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{inv:{items:{tonic:{name:'Bitter tonic',quantity:'3'}}}},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const checkpoint = structuredClone(h.files.get(jsonKey))
  h.rows.push(msg('u2','user','I wait.'),msg('a2','assistant','The sky brightens.'))
  h.result.next = {statePatch:{world:{time:'Dawn'},inv:{items:{tonic:{quantity:'-1'}}}},mapPatch:{}}
  expect((await h.run()).status).toBe('error')
  expect(h.files.get(jsonKey)).toEqual(checkpoint)
})

test('the legacy Rebuild inventory envelope cannot bypass structured inventory validation', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{inv:'<state:inv><items><item><id>tonic</id><name>Bitter tonic</name><quantity>-1</quantity></item></items></state:inv>'},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('error')
  expect(h.files.has(jsonKey)).toBe(false)
})

test('Rebuild refuses to save a prose wallet in place of structured balances', async()=>{
  const h = await harness([...old], {})
  h.result.next = {statePatch:{inv:'<state:inv><wallet>40 Crowns</wallet></state:inv>'},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('error')
  expect(h.files.has(jsonKey)).toBe(false)
})

test('Analyze keeps legacy notes through a world-only turn and a new wallet balance', async()=>{
  const saved = legacy()
  const inventory = '<state:inv><items><item>Brass compass</item></items><wallet>40 Crowns</wallet></state:inv>'
  saved.internalState.sections.inv = inventory
  const rows = [...old,msg('u2','user','I wait.'),msg('a2','assistant','Dawn breaks.')]
  const h = await harness(rows,{[legacyKey]:saved})
  h.result.next = {statePatch:{world:{time:'Dawn'}},mapPatch:{}}
  const updated = await h.run()
  expect(updated.status).toBe('ready')
  expect(JSON.parse(h.requests[0].messages[1].content).atlas.state.inv.legacyInventory).toEqual(['Brass compass','40 Crowns'])
  expect(updated.internalState.sections.inv).toBe(inventory)
  expect(h.files.get(legacyKey)).toEqual(saved)

  rows.push(msg('u3','user','I buy a ticket.'),msg('a3','assistant','You have two Transit tokens left.'))
  h.result.next = {statePatch:{inv:{wallet:{'Transit tokens':'2'}}},mapPatch:{}}
  expect((await h.run()).status).toBe('ready')
  const reloaded = await harness(rows,Object.fromEntries(h.files))
  const snapshot = (await reloaded.init()).internalState.sections.inv
  expect(snapshot).toContain('<wallet>40 Crowns</wallet>')
  expect(snapshot).toContain('<currency>Transit tokens</currency><amount>2</amount>')
})

test('the first swipe after Rebuild recovers a pre-turn checkpoint once and never imports the rejected ending', async()=>{
  const rows = [...old,msg('u2','user','I look around.'),msg('a2','assistant','Discarded ending: you find a ruby.')]
  const initial = await harness(rows,{})
  initial.result.next = {statePatch:{inv:{items:{ruby:{name:'Ruby',quantity:'1'}}}},mapPatch:{}}
  expect((await initial.run('rebuild')).status).toBe('ready')
  expect(initial.files.get(jsonKey).previousTurn).toBeUndefined()
  const h = await harness(rows,Object.fromEntries(initial.files))
  const oldSave = structuredClone(h.files.get(jsonKey))
  rows[3] = {...rows[3],swipe_id:1,content:'You find silver.'}
  h.result.next = {statePatch:{world:{fields:{ct:'28'}},inv:{items:{compass:{name:'Compass',quantity:'1'}}}},mapPatch:{}}
  h.result.during = () => {
    if (h.requests.length === 2) h.result.next = {statePatch:{inv:{items:{silver:{name:'Silver',quantity:'1'}}}},mapPatch:{}}
  }
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  await h.until(()=>h.notices.some(x=>['ready','stale','error'].includes(x.status)))
  expect(h.notices.at(-1)?.status).toBe('ready')
  expect(h.requests).toHaveLength(2)
  const seed = h.requests[0].messages[1].content
  expect(seed).toContain(old[1].content)
  expect(seed).not.toContain('I look around.')
  expect(seed).not.toContain('Discarded ending')
  expect(seed).not.toContain('You find silver.')
  const latest = h.files.get(jsonKey)
  expect(latest.previousTurn.state.analyzedMessageId).toBe('a1')
  expect(h.notices.at(-1)?.internalState.sections.inv).toContain('Silver')
  expect(h.notices.at(-1)?.internalState.sections.inv).not.toContain('Ruby')
  // The recovery model's suggested 28 cannot renumber the second visible reply.
  expect(h.notices.at(-1)?.internalState.sections.world).toContain('<ct>2</ct>')
  expect(h.writes.filter(path => path === jsonKey)).toEqual([jsonKey])
  const backupPath = h.writes.find(path => path.startsWith('lumi-atlas-v2/swipe-backups/'))
  expect(backupPath).toBeDefined()
  expect(h.files.get(backupPath!)).toEqual(oldSave)
  expect(latest).not.toEqual(oldSave)
  const restarted = await harness(rows,Object.fromEntries(h.files))
  rows[3] = {...rows[3],swipe_id:2,content:'You find nothing.'}
  expect((await restarted.run()).status).toBe('ready')
  expect(restarted.requests).toHaveLength(1)
  expect((await restarted.init()).internalState.sections.inv).toContain('Compass')
  expect((await restarted.init()).internalState.sections.inv).not.toContain('Silver')
})

test('selecting a different latest swipe during Rebuild does not poison the saved Atlas', async()=>{
  const rows = [...old, msg('u2','user','I look.'), msg('a2','assistant','The original ending.')]
  const h = await harness(rows,{})
  expect((await h.run('rebuild')).status).toBe('ready')
  await h.send({type:'set_chat_config',chatId:chat,autoUpdate:false})
  const saved = structuredClone(h.files.get(jsonKey))
  h.result.during = () => {
    h.result.during = undefined
    rows[3] = {...rows[3], swipe_id:1, content:'The selected ending.'}
    h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  }
  await h.send({type:'analyze',chatId:chat,mode:'rebuild'})
  await h.until(()=>h.notices.some(x=>x.status==='stale' || (x.status==='idle' && x.state?.stale)))
  expect(h.files.get(jsonKey)).toEqual(saved)
  expect((await h.run()).status).toBe('ready')
  expect(h.files.get(jsonKey).sourceRevision.swipe_id).toBe(1)
})

test('a valid recovered base is reused when the selected swipe changes during recovery', async()=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','You find a ruby.')]
  const h = await harness(rows,{})
  expect((await h.run('rebuild')).status).toBe('ready')
  rows[3] = {...rows[3],swipe_id:1,content:'You find silver.'}
  h.result.during = () => {
    h.result.during = undefined
    rows[3] = {...rows[3],swipe_id:2,content:'You find amber.'}
    h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  }
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  await h.until(()=>h.files.get(jsonKey).sourceRevision.swipe_id===2)
  expect(h.requests).toHaveLength(3) // original Rebuild, one recovery, one Analyze
  expect(JSON.parse(h.requests[2].messages[1].content).turn.at(-1).content).toBe('You find amber.')
  expect(h.writes.filter(path => path === jsonKey)).toEqual([jsonKey,jsonKey])
})

test('a swipe during the recovery write restores the previous save without announcing success', async()=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','The original ending.')]
  const h = await harness(rows,{})
  expect((await h.run('rebuild')).status).toBe('ready')
  await h.send({type:'set_chat_config',chatId:chat,autoUpdate:false})
  const saved = structuredClone(h.files.get(jsonKey))
  const n = h.notices.length
  rows[3] = {...rows[3], swipe_id:1,content:'The first alternate.'}
  h.result.duringSave = key => {
    if (key !== jsonKey) return
    h.result.duringSave = undefined
    rows[3] = {...rows[3],swipe_id:2,content:'The selected alternate.'}
    h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  }
  await h.send({type:'analyze',chatId:chat,mode:'update'})
  await h.until(()=>h.notices.slice(n).some(x=>x.status==='idle' && x.state?.stale))
  expect(h.notices.slice(n).some(x=>x.status==='ready')).toBe(false)
  expect(h.files.get(jsonKey)).toEqual(saved)
  expect((await h.run()).status).toBe('ready')
  expect(h.files.get(jsonKey).sourceRevision.swipe_id).toBe(2)
  expect(h.requests).toHaveLength(4)
})

test('manual Analyze recovers when deleting the active swipe leaves its replacement at the same index', async()=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','The original ending.')]
  const h = await harness(rows,{})
  expect((await h.run('rebuild')).status).toBe('ready')
  await h.send({type:'set_chat_config',chatId:chat,autoUpdate:false})
  rows[3] = {...rows[3],content:'The remaining ending.'}
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'deleted',swipeId:0,previousSwipeId:0})
  await h.until(()=>h.notices.some(x=>x.status==='idle' && x.state?.stale))
  expect(h.requests).toHaveLength(1)
  const restarted = await harness(rows,Object.fromEntries(h.files))
  expect((await restarted.init()).statusMessage).toContain('no Rebuild is needed')
  expect((await restarted.run()).status).toBe('ready')
  expect(restarted.files.get(jsonKey).sourceRevision.content).toBe('The remaining ending.')
  expect(restarted.requests).toHaveLength(2)
})

test.each([false,true])('manual swipe recovery only reuses an unchanged connection (changed: %s)', async(changed)=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','You find the original item.')]
  const h = await harness(rows,{})
  expect((await h.run('rebuild')).status).toBe('ready')
  await h.send({type:'set_chat_config',chatId:chat,autoUpdate:false})
  const saved = structuredClone(h.files.get(jsonKey))
  rows[3] = {...rows[3], swipe_id:1,content:'You find a different item.'}
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  await h.until(()=>h.notices.some(x=>x.status==='idle'))
  expect(h.requests).toHaveLength(1)
  h.result.during = () => {
    if (h.requests.length === 3) h.result.next = {statePatch:{invalid_section:{}},mapPatch:{}}
  }
  expect((await h.run()).status).toBe('error')
  expect(h.files.get(jsonKey)).toEqual(saved)
  h.result.during = undefined
  h.result.next = quiet
  if (changed) {
    const connections = (globalThis as Bag).spindle.connections
    const [profile] = await connections.list()
    connections.list = async () => [{...profile,api_url:'https://changed.example.invalid/v1'}]
  }
  expect((await h.run()).status).toBe('ready')
  expect(h.requests).toHaveLength(changed ? 5 : 4)
  expect(h.files.get(jsonKey).sourceRevision.swipe_id).toBe(1)
  expect(h.files.get(jsonKey).previousTurn.state.analyzedMessageId).toBe('a1')
})

test('swiping an earlier reply still requires reconciliation and does not run the recovery model', async()=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','You find a ruby.')]
  const h = await harness(rows,{})
  expect((await h.run('rebuild')).status).toBe('ready')
  rows[1] = {...rows[1],swipe_id:1,content:'The sun stays up.'}
  h.event('MESSAGE_SWIPED',{message:rows[1],action:'navigated'})
  await h.until(()=>h.notices.some(x=>x.status==='stale'))
  expect(h.requests).toHaveLength(1)
  expect(h.files.get(jsonKey).state.stale).toBe(true)
})

test('regenerating a latest reply without a pre-turn checkpoint does not mark its blank staging swipe stale', async()=>{
  const rows = [...old,msg('u2','user','I look around.'),msg('a2','assistant','You find a ruby.')]
  const h = await harness(rows,{})
  expect((await h.run('rebuild')).status).toBe('ready')
  const gen = {generationId:'regen',generationType:'regenerate',targetMessageId:'a2',targetSwipeId:1}
  rows[3] = {...rows[3],content:'',swipe_id:1}
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'added'})
  h.event('GENERATION_STARTED',gen)
  await h.until(()=>h.notices.some(x=>x.status==='idle' || x.status==='stale'))
  expect(h.notices.at(-1)?.status).toBe('idle')
  rows[3] = {...rows[3],content:'You find nothing.'}
  h.event('MESSAGE_EDITED',{message:rows[3]})
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'updated'})
  h.event('GENERATION_ENDED',{...gen,messageId:'a2'})
  await h.until(()=>h.files.get(jsonKey).sourceRevision.swipe_id===1)
  expect(h.requests).toHaveLength(3)
  expect(h.notices.some(x=>x.status==='stale')).toBe(false)
})

test('latest swipes reuse the persisted pre-reply checkpoint until the next turn commits', async()=>{
  const rows = [...old,msg('u2','user','I look around.'),msg('a2','assistant','You find a ruby.')]
  const initial = await harness(rows)
  initial.result.next = {statePatch:{inv:{inv:'Brass compass; Ruby'}},mapPatch:{}}
  expect((await initial.run()).status).toBe('ready')
  const h = await harness(rows,Object.fromEntries(initial.files))
  async function select(swipe_id:number, content:string, inv:string) {
    rows[rows.length-1] = {...rows.at(-1)!, swipe_id, content}
    h.result.next = {statePatch:{inv:{inv}},mapPatch:{}}
    const n = h.notices.length
    h.event('MESSAGE_SWIPED',{messageId:rows.at(-1)!.id,action:'selected'})
    await h.until(()=>h.notices.slice(n).some(x=>['ready','stale','error'].includes(x.status)))
    return h.notices.at(-1)!
  }
  const silver = await select(1,'You find silver.','Brass compass; Silver')
  expect(silver.status).toBe('ready')
  expect(silver.internalState.sections.world).toContain('<ct>29</ct>')
  expect(JSON.parse(h.requests[0].messages[1].content).atlas.state.inv.inv).toBe('Brass compass')
  expect((await select(2,'You find amber.','Brass compass; Amber')).status).toBe('ready')
  expect(JSON.parse(h.requests[1].messages[1].content).atlas.state.inv.inv).toBe('Brass compass')
  rows.push(msg('u3','user','I walk on.'),msg('a3','assistant','You reach a bridge.'))
  h.result.next = quiet
  expect((await h.run()).status).toBe('ready')
  const next = await select(1,'You reach a well.','Brass compass; Amber')
  expect(next.status).toBe('ready')
  expect(next.internalState.sections.world).toContain('<ct>30</ct>')
  expect(JSON.parse(h.requests[3].messages[1].content).atlas.state.inv.inv).toBe('Brass compass; Amber')
  expect(h.bgReads).toEqual([])
})

test('a newer swipe supersedes an in-flight alternate without marking history stale', async()=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','You find a ruby.')]
  const h = await harness(rows)
  expect((await h.run()).status).toBe('ready')
  rows[3] = {...rows[3],swipe_id:1,content:'You find silver.'}
  h.result.during = () => {
    h.result.during = undefined
    h.event('MESSAGE_EDITED',{message:{...rows[3]}})
    rows[3] = {...rows[3],swipe_id:2,content:'You find amber.'}
    h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  }
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  await h.until(()=>h.files.get(jsonKey).sourceRevision.swipe_id===2)
  expect(h.writes.filter(key => !key.includes('/rebuild-commits/'))).toEqual([jsonKey,jsonKey])
  expect(h.notices.some(x=>x.status==='stale')).toBe(false)
  expect((await h.init()).internalState.sections.world).toContain('<ct>29</ct>')
})

test('a swipe after an interrupted proposal can be retried without moving the checkpoint', async()=>{
  const rows = [...old,msg('u2','user','I look around.'),msg('a2','assistant','You find a ruby.')]
  const h = await harness(rows)
  h.result.next = {statePatch:{inv:{inv:'Brass compass; Ruby'}},mapPatch:{}}
  expect((await h.run()).status).toBe('ready')
  const saved = structuredClone(h.files.get(jsonKey))
  rows[3] = {...rows[3],swipe_id:1,content:'You find silver.'}
  h.result.next = {statePatch:{inventory_typo:{foo:'bad'}},mapPatch:{}}
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  await h.until(()=>h.notices.at(-1)?.status==='error')
  expect(h.files.get(jsonKey)).toEqual(saved)
  expect((await h.init()).state.stale).toBe(true)
  h.result.next = quiet
  const retried = await h.run()
  expect(retried.status).toBe('ready')
  expect(retried.internalState.sections.inv).not.toContain('Ruby')
  expect(h.files.get(jsonKey).previousTurn).toEqual(saved.previousTurn)
})

test('regeneration follows a different swipe selected during streaming', async()=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','You find a ruby.')]
  const h = await harness(rows)
  expect((await h.run()).status).toBe('ready')
  const gen = {generationId:'regen',generationType:'regenerate',targetMessageId:'a2',targetSwipeId:1}
  h.event('GENERATION_STARTED',gen)
  rows[3] = {...rows[3],swipe_id:2,content:'You find amber.'}
  const reads = (globalThis as Bag).spindle.chat.getMessages
  let sawNavigation = false
  ;(globalThis as Bag).spindle.chat.getMessages = async (...args:unknown[]) => {sawNavigation = true; return reads(...args)}
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'navigated'})
  await h.until(()=>sawNavigation)
  h.event('GENERATION_ENDED',{...gen,messageId:'a2'})
  await h.until(()=>h.files.get(jsonKey).sourceRevision.swipe_id===2)
  expect(h.requests).toHaveLength(2)
})

test('malformed archive in a swipe checkpoint cannot overwrite the current save', async()=>{
  const rows = [...old,msg('u2','user','I look.'),msg('a2','assistant','You find a ruby.')]
  const initial = await harness(rows)
  expect((await initial.run()).status).toBe('ready')
  const saved = initial.files.get(jsonKey)
  saved.previousTurn.archives.local = [{}]
  const h = await harness(rows,Object.fromEntries(initial.files))
  expect((await h.init()).error).toBeNull()
  rows[3] = {...rows[3],swipe_id:1,content:'You find silver.'}
  h.result.next = {statePatch:{invalid_section:{}},mapPatch:{}}
  expect((await h.run()).status).toBe('error')
  expect(h.requests).toHaveLength(1) // reconstruct rather than using the malformed backup
  expect(h.files.get(jsonKey)).toEqual(saved)
})

test('regeneration reads the pre-reply state and analyzes only the final selected response', async()=>{
  const rows = [...old,msg('u2','user','I look around.'),msg('a2','assistant','You find a ruby.')]
  const h = await harness(rows)
  h.result.next = {statePatch:{inv:{inv:'Brass compass; Ruby'}},mapPatch:{}}
  expect((await h.run()).status).toBe('ready')
  const gen = {generationId:'regen',generationType:'regenerate',targetMessageId:'a2',targetSwipeId:1}
  rows[3] = {...rows[3],content:'',swipe_id:1}
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'added'})
  h.event('GENERATION_STARTED',gen)
  const rp = JSON.stringify(await h.rp({generationType:'regenerate',excludeMessageId:'a2'},'I check the Brass compass and Ruby.'))
  expect(rp).toContain('Legacy inventory')
  expect((JSON.parse(rp).messages.at(-1).content as string)).not.toContain('Ruby')
  rows[3].content = 'You find nothing.'
  h.result.next = quiet
  h.event('MESSAGE_SWIPED',{message:rows[3],action:'updated'})
  h.event('GENERATION_ENDED',{...gen,messageId:'a2'})
  await h.until(()=>h.files.get(jsonKey).sourceRevision.swipe_id === 1)
  expect(h.requests).toHaveLength(2)
  expect(h.notices.some(x=>x.status==='stale')).toBe(false)
  expect((await h.init()).internalState.sections.inv).not.toContain('Ruby')
})

test('a settled chat analyzes just the newest exchange against JSON; sparse saves are not bootstrap requests', async()=>{
  const rows = [...old, msg('hidden','user','HiddenMarker',true), msg('u2','user','I cry and step back.'), msg('s','system','SystemMarker'),msg('a2','assistant','Kris stops by the bench.')]
  const h = await harness(rows)
  h.result.next = {statePatch:{world:{user_pos:'Beside the bench'}}, mapPatch:{}}
  const status = await h.run('auto')
  expect(h.bgReads).toEqual([])
  expect(h.requests).toHaveLength(1)
  const req = h.requests[0]
  const data = JSON.parse(req.messages[1].content)
  expect(data.turn.map((m:Bag)=>m.content)).toEqual(['I cry and step back.','Kris stops by the bench.'])
  expect(data.atlas.state.world.user_pos).toBe('By the column')
  expect(data.atlas.maps.world.tiles).toEqual([])
  expect(req.messages[0].content).not.toContain('INITIALIZATION')
  const instructions = req.messages[0].content as string
  expect(instructions).toMatch(/1\. Extract outcomes[\s\S]+2\. Compare state[\s\S]+3\. Gate map work[\s\S]+4\. Validate and emit/)
  expect(instructions).toContain('Do not inspect map tiles, pins, roads or coordinates')
  expect(instructions).toContain('Pain: 30%')
  expect(req.reasoning).toEqual({source:'inherit'})
  expect(status.status).toBe('ready')
  expect(status.internalState.sections.world).toContain('<user_pos>Beside the bench</user_pos>')
  expect(status.state.lastTurnChanges).toEqual(['Position: Beside the bench'])
  expect(status.internalState.sections.world).toContain('<ct>29</ct>')
  expect(status.internalState.sections.inv).toBe(legacy().internalState.sections.inv)
  expect(h.files.get(legacyKey)).toEqual(legacy())
  expect(h.files.get(jsonKey)?.schema).toBe(2)
})

test('direct edits use the sidecar without advancing or writing the RP turn', async()=>{
  const h = await harness([...old])
  h.result.next = {statePatch:{world:{user_pos:'By the east door'}},mapPatch:{}}
  const edited = await h.run('edit','Correct my position to the east door.')
  expect(edited.status).toBe('ready')
  expect(edited.message).toContain('Atlas edit saved')
  expect(h.requests).toHaveLength(1)
  const data = JSON.parse(h.requests[0].messages[1].content)
  expect(data.instruction).toBe('Correct my position to the east door.')
  expect(data.turn).toBeUndefined()
  expect(h.bgReads).toEqual([])
  expect(edited.internalState.sections.world).toContain('<ct>28</ct>')
  expect(edited.internalState.sections.world).toContain('By the east door')
  expect(edited.state.analyzedMessageId).toBe('a1')
  expect(h.rows).toEqual(old)
  expect((await h.run('edit','  ')).status).toBe('error')
  expect(h.requests).toHaveLength(1)
  h.result.next = {statePatch:{world:{ct:'100'}},mapPatch:{}}
  expect((await h.run('edit','Change the turn number.')).status).toBe('error')
  expect(h.writes.filter(key => !key.includes('/rebuild-commits/'))).toEqual([jsonKey])
  h.rows.push(msg('u2','user','I wait.'),msg('a2','assistant','I wait beside the door.'))
  expect((await h.run('edit','Correct the clock.')).status).toBe('error')
  expect(h.requests).toHaveLength(2)
})

test('an empty diff acknowledges the reply once, also after upgrading and restarting', async()=>{
  const rows = [...old,msg('u2','user','I wait.'),msg('a2','assistant','Nothing else changes.')]
  const h = await harness(rows)
  const done = await h.run()
  expect(done.status).toBe('ready')
  expect(done.internalState.sections.world).toContain('<ct>29</ct>')
  expect(done.state.analyzedMessageId).toBe('a2')
  expect(done.message).toMatch(/no story changes/i)
  const resumed = await harness(rows,Object.fromEntries(h.files))
  const initial = await resumed.init()
  expect(initial.internalState).toEqual(done.internalState)
  await resumed.run()
  expect(resumed.requests).toHaveLength(0)
  expect(resumed.writes).toHaveLength(0)
  expect(JSON.stringify(await resumed.rp())).toContain('By the column')
})

test('Rebuild includes older visible transcript and background; the next Analyze does not', async()=>{
  const rows = Array.from({length:120},(_,i)=>msg(`m${i}`,i%2?'assistant':'user',i===0?'OpeningMarker':i===41?'The Ferry Guild publicly credited Kris for saving the crossing. They took the ferry from Reed Bank to Salt Pier.':`Repeated history ${i}`))
  rows.splice(10, 0, msg('hidden','assistant','UnselectedSecret',true),msg('system','system','SystemOnlyMarker'))
  const h = await harness(rows,{})
  h.result.next = {statePatch:{reputation:'<state:reputation><ent_rep><name>Ferry Guild</name><score>200</score><standing>Trusted</standing><note>The guild publicly credited Kris for saving the crossing.</note></ent_rep></state:reputation>'},mapPatch:{region:{id:'river', name:'River District', tiles:[{id:'bank',name:'Reed Bank',x:0,y:0,w:15,h:15},{id:'pier',name:'Salt Pier',x:20,y:0,w:15,h:15}],roads:[{from:'bank',to:'pier',kind:'ferry'}]}}}
  const seeded = await h.run('rebuild')
  expect(seeded.status).toBe('ready')
  expect(seeded.message).toContain('from 120 story messages')
  expect(seeded.state.maps.region.roads).toEqual([expect.objectContaining({from:'bank',to:'pier'})])
  expect((await h.init()).internalState.sections.reputation).toContain('<name>Ferry Guild</name>')
  const text = h.requests[0].messages.map((x:Bag)=>x.content).join('\n')
  for (const marker of ['OpeningMarker','LoreOnlyMarker','PersonaOnlyMarker','CardOnlyMarker','INITIALIZATION PASS']) expect(text).toContain(marker)
  expect(text).toMatch(/1\. Establish current facts[\s\S]+2\. Seed state[\s\S]+3\. Build maps[\s\S]+4\. Validate and emit/)
  expect(text).toContain('FULL VISIBLE TRANSCRIPT — 120 messages')
  expect(text.indexOf('OpeningMarker')).toBeLessThan(text.indexOf('The Ferry Guild publicly credited Kris'))
  expect(text.indexOf('The Ferry Guild publicly credited Kris')).toBeLessThan(text.indexOf('Repeated history 119'))
  expect(text).not.toMatch(/UnselectedSecret|SystemOnlyMarker/)
  expect(text).toContain('Reconstruct each faction’s standing independently')
  expect(text).toContain('retain earlier visited hubs and confirmed routes')
  h.bgReads.length=0
  rows.push(msg('u3','user','We return three days later.'),msg('a3','assistant','The flooding has cut off the road. The courier made it to the port.'))
  h.result.next = {tier:'timeskip', statePatch:{world:{time:'Morning',weather:'Flooding'}, offscreen_agendas:{Courier:{loc:'Port',agenda:'Deliver the letter',why:'Warn the harbor master'}}}, mapPatch:{}}
  const later = await h.run()
  expect(h.requests).toHaveLength(2)
  expect(h.requests[1].parameters.max_tokens ?? Infinity).toBeGreaterThanOrEqual(h.requests[0].parameters.max_tokens ?? 8192)
  expect(h.bgReads).toEqual([])
  expect(h.requests[1].messages[1].content).not.toContain('OpeningMarker')
  expect(h.requests[1].messages[1].content).not.toContain('They took the ferry from Reed Bank to Salt Pier.')
  expect(later.status).toBe('ready')
  expect(later.internalState.sections.offscreen_agendas).toContain('<loc>Port</loc>')
})

test('Rebuild reads chat-attached story memory beyond the activated entries and first page', async()=>{
  const h = await harness([...old], {})
  const host = (globalThis as Bag).spindle
  host.chats.get = async () => ({id:chat, character_id:'char', metadata:{chat_world_book_ids:['story','story']}})
  const requested: string[] = []
  const entries = [
    {id:'one',comment:'Chapter 1',content:'The old guild bargain. ' + 'Memory detail. '.repeat(100) + 'EndOfChapterOne'},
    {id:'disabled',disabled:true,content:'DoNotImport'},
    {id:'two',comment:'Chapter 2',content:'The dock was reopened.'},
    {id:'copy',comment:'Chapter 2',content:'The dock was reopened.'},
  ]
  host.world_books.entries.list = async (id:string, options:Bag) => {
    requested.push(id)
    return {data:entries.slice(options.offset,options.offset + 2),total:entries.length}
  }
  expect((await h.run('rebuild')).status).toBe('ready')
  const prompt = h.requests[0].messages[1].content
  expect(prompt).toContain('CHAT-ATTACHED LOREBOOKS')
  expect(prompt).toContain('EndOfChapterOne')
  expect(prompt).toContain('The dock was reopened.')
  expect(prompt.split('The dock was reopened.')).toHaveLength(2)
  expect(prompt).not.toContain('DoNotImport')
  expect(requested).toEqual(['story','story'])
  expect(h.notices.some(n=>n.message?.includes('2 attached lorebook entries'))).toBe(true)
  h.rows.push(msg('u2','user','I wait.'),msg('a2','assistant','Nothing changes.'))
  expect((await h.run()).status).toBe('ready')
  expect(requested).toEqual(['story','story'])
  expect(h.requests[1].messages[1].content).not.toContain('EndOfChapterOne')
})

test('Rebuild profile receives full attached books; settled updates use their own profile', async()=>{
  const h = await harness([...old], {})

  const host = (globalThis as Bag).spindle
  host.connections.list = async () => [
    {id:'selected',name:'Fast',model:'fast-model',provider:'fixture'},
    {id:'long',name:'Long',model:'long-model',provider:'fixture'},
  ]
  await h.send({type:'set_connection',target:'rebuild',connectionId:'long'})
  await h.send({type:'set_reasoning_mode',reasoningMode:'off'})
  expect((await h.init()).config).toMatchObject({connectionId:'selected',rebuildConnectionId:'long',reasoningMode:'off'})
  host.chats.get = async () => ({id:chat,metadata:{chat_world_book_ids:['story']}})
  const pages: number[] = []
  host.world_books.entries.list = async (id:string, {offset,userId}:Bag) => {
    expect(id).toBe('story')
    expect(userId).toBe(uid)
    pages.push(offset)
    return {data:[{id:`chapter-${offset}`,content:offset === 20 ? 'Chapter '.repeat(6500)+'EndOfLongChapter' : `Earlier chapter ${offset}`}],total:21}
  }
  const regular = host.generate.rawStream
  const staged = stagedFixture()
  const rebuildRequests: Bag[] = []
  host.generate.rawStream = (request: Bag) => { rebuildRequests.push(request); return staged.stream(request) }
  expect((await h.run('rebuild')).status).toBe('ready')
  expect(staged.seen.map(call => call.stage)).toEqual(groupedStages)
  expect(rebuildRequests.every(r => r.connection_id === 'long' && r.reasoning.source === 'off')).toBe(true)
  for (const {text} of staged.seen) expect(text).toContain('EndOfLongChapter')
  expect(pages).toEqual(Array.from({length:21}, (_, i) => i))
  host.generate.rawStream = regular
  h.rows.push(msg('u2','user','I wait.'),msg('a2','assistant','Nothing changes.'))
  expect((await h.run()).status).toBe('ready')
  expect(h.requests[0].connection_id).toBe('selected')
  expect(h.requests[0].messages[1].content).not.toContain('EndOfLongChapter')
  expect(pages).toHaveLength(21)
  const checkpoint = structuredClone(h.files.get(jsonKey))
  host.generate.rawStream = async function* () { throw new Error('context_length_exceeded') }
  expect((await h.run('rebuild')).message).toContain('Choose a Rebuild connection with a larger context window')
  expect(h.files.get(jsonKey)).toEqual(checkpoint)
  host.connections.list = async () => [{id:'selected',name:'Fast',model:'fast-model',provider:'fixture'}]
  expect((await h.run('rebuild')).message).toContain('Rebuild connection is unavailable')
  expect(h.requests).toHaveLength(1)
})

test('empty attached books are distinguished from unavailable ones', async()=>{
  const h = await harness([...old], {})
  const host = (globalThis as Bag).spindle
  host.chats.get = async () => ({id:chat, metadata:{chat_world_book_ids:['empty']}})
  host.world_books.entries.list = async () => ({data:[],total:0})
  host.world_books.get = async (id:string, user:string) => ({id: id === 'empty' && user === uid ? id : null})
  expect((await h.run('rebuild')).message).not.toContain('some attached lore missing')
  host.world_books.get = async () => null
  expect((await h.run('rebuild')).message).toContain('some attached lore missing')
})

test('Rebuild preserves distinct character labels and keyword-only identities in lore', async()=>{
  const h = await harness([...old], {})
  const host = (globalThis as Bag).spindle
  host.characters.get = async () => ({name:'Harbor Chronicle',world_book_ids:['setting']})
  host.world_books.entries.list = async () => ({total:4,data:[
    {id:'1',comment:'Bert Vale',content:'Works at the ferry.'},
    {id:'2',comment:'Clara Vale',content:'Works at the ferry.'},
    {id:'3',key:['Ada Vale'],content:'Works at the ferry.'},
    {id:'4',comment:'Bert Vale',content:'Works at the ferry.'},
  ]})
  expect((await h.run('rebuild')).status).toBe('ready')
  const prompt = h.requests[0].messages[1].content as string
  expect(prompt).toContain('Clara Vale')
  expect(prompt).toContain('Ada Vale')
  expect(prompt.match(/Bert Vale/g)).toHaveLength(1)
})

test('Rebuild falls back to unseen activated entries from a partly unreadable bound book', async()=>{
  const h = await harness([...old], {})
  const host = (globalThis as Bag).spindle
  host.characters.get = async () => ({name:'Harbor Chronicle',world_book_ids:['setting']})
  host.world_books.entries.list = async (_id:string,{offset}:Bag) => {
    if (offset) throw new Error('second page failed')
    return {total:2,data:[{id:'seen',comment:'Read from page',content:'Already included'}]}
  }
  host.world_books.getActivated = async () => ['seen','missing'].map(id=>({id,bookId:'setting'}))
  host.world_books.entries.get = async (id:string) => ({world_book_id:'setting',content:id === 'seen' ? 'Duplicate lookup' : 'Recovered active NPC'})
  const status = await h.run('rebuild')
  expect(status.status).toBe('ready')
  expect(status.message).toContain('some character-bound lore missing')
  expect(h.requests[0].messages[1].content).toContain('Recovered active NPC')
  expect(h.requests[0].messages[1].content).not.toContain('Duplicate lookup')
})

test('old saved offscreen interviews are excluded from the UI and next turn', async () => {
  const save = legacy()
  save.state = {...save.state, maps:applyAnalyzeMap(save.state, {local:{tiles:[{id:'pier',name:'Pier',pins:[{id:'hero',name:'Kris Lyons',isPlayer:true}]}]}}).maps}
  const sections = { ...save.internalState.sections,
    onscreen:'<state:onscreen><ent_on><name>Ada</name></ent_on><ent_on><name>Kris Lyons</name></ent_on></state:onscreen>',
    thoughts:'<state:thoughts><ent_think><name>Ada</name><tQ1>Stay</tQ1></ent_think><ent_think><name>Ben</name><tQ1>Private old answer</tQ1></ent_think><ent_think><name>Kris Lyons</name><tQ1>Player secret</tQ1></ent_think></state:thoughts>' }
  const h = await harness([...old], {[legacyKey]:{...save,internalState:{sections}}})
  const current = await h.init()
  expect(current.internalState.sections.thoughts).toContain('Stay')
  expect(current.internalState.sections.thoughts).not.toContain('Private old answer')
  expect(current.internalState.sections.thoughts).not.toContain('Player secret')
  const rp = JSON.stringify(await h.rp())
  expect(rp).toContain('Ada')
  expect(rp).not.toContain('Stay')
  expect(rp).not.toContain('Private old answer')
  expect(h.files.get(legacyKey).internalState.sections.thoughts).toContain('Private old answer')
  h.rows.push(msg('u2','user','Wait.'),msg('a2','assistant','A bell rings.'))
  expect((await h.run('auto')).status).toBe('ready')
  expect(h.requests[0].messages[1].content).not.toContain('Private old answer')
})

test('an unseen lorebook cast member survives Rebuild and progresses in Analyze', async()=>{
  const h = await harness([...old], {})
  const host = (globalThis as Bag).spindle
  const name = 'Iona Vale'
  const thoughts = {tQ1:'Open the ferry route.',tQ2:'Wary about the delay.',tQ3:'The crew is waiting.',tQ4:'Their pay depends on it.',tQ5:'Give me a real departure time.'}
  host.characters.get = async () => ({name:'Harbor Chronicle', description:'Long introduction. '.repeat(300) + 'CAST AT END', world_book_ids:['setting','setting']})
  const reads: number[] = []
  host.world_books.entries.list = async (id:string, {offset = 0, userId}:Bag) => {
    expect([id,userId]).toEqual(['setting',uid])
    reads.push(offset)
    if (!offset) return {data:Array.from({length:28},(_,i)=>({id:`place-${i}`,content:`Place ${i}: `+'Long geography. '.repeat(45)})),total:30}
    return {data:[{id:'hidden',disabled:true,content:'DISABLED CAST'},{id:'unseen',comment:name,content:'Ferry captain working from the north pier. Waiting for the tide.'}],total:30}
  }
  h.result.next = {statePatch:{
    offscreen_agendas:{records:[{name,fields:{loc:'North Pier',agenda:'Waiting for the tide',why:'The ferry needs deeper water',goal:'Open the ferry route'}}]},
    thoughts:{records:[{name,fields:thoughts},{name:'Ada',fields:thoughts},{name:'Kris Lyons',fields:{tQ1:'Player secret'}}]},
    onscreen:{records:[{name:'Ada',fields:{move:'Wait'}},{name:'Kris Lyons',fields:{move:'Stay'}}]},
  },mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('ready')
  const rebuild = h.requests[0].messages[1].content as string
  expect(rebuild).toContain('[CHARACTER-BOUND LOREBOOKS]')
  expect(rebuild).toContain('CAST AT END')
  expect(rebuild).toContain(name)
  expect(rebuild.split('FULL VISIBLE TRANSCRIPT')[1]).not.toContain(name)
  expect(rebuild).not.toContain('DISABLED CAST')
  expect(reads).toEqual([0,28])

  h.rows.push(msg('u2','user','I eat breakfast.'),msg('a2','assistant','Two hours pass. The tide comes in.'))
  h.result.next = {statePatch:{offscreen_agendas:{[name]:{agenda:'Preparing for departure'}},thoughts:{[name]:{tQ2:'Relieved the tide is in.'},'Kris Lyons':{tQ1:'Player secret'}}},mapPatch:{}}
  const next = await h.run('auto')
  expect(next.status).toBe('ready')
  expect(reads).toEqual([0,28])
  expect(h.requests).toHaveLength(2)
  const request = h.requests[1].messages
  const data = JSON.parse(request[1].content)
  expect(data.atlas.state.offscreen_agendas[name].agenda).toBe('Waiting for the tide')
  expect(data.atlas.state.thoughts).toEqual({Ada:thoughts})
  expect(data.turn.map((m:Bag)=>m.content).join(' ')).not.toContain(name)
  expect(request[0].content).toContain('Review the entire saved cast')
  for (const prompt of [rebuild, request[0].content]) {
    expect(prompt).toContain("What's your goal right now?")
    expect(prompt).toContain('How do you feel about what just happened?')
    expect(prompt).toContain('Where is your mind right now?')
    expect(prompt).toContain('Why do you care?')
    expect(prompt).toContain('If you could speak your mind right now, what would you actually say?')
  }
  expect(next.internalState.sections.offscreen_agendas).toContain('<agenda>Preparing for departure</agenda>')
  for (const [key,value] of Object.entries(thoughts)) {
    expect(next.internalState.sections.thoughts).toContain(`<${key}>${value}</${key}>`)
  }
  expect(next.internalState.sections.thoughts).not.toContain('Player secret')
  expect(next.internalState.sections.thoughts).not.toContain(name)
  const resumed = await harness(h.rows,Object.fromEntries(h.files))
  expect((await resumed.init()).internalState.sections.thoughts).toBe(next.internalState.sections.thoughts)
})

test('Rebuild replaces a redrawn zone without archiving a duplicate, but preserves different zones', async()=>{
  const h = await harness(old, {})
  const result = (id: string, name: string, rooms: string[]) => ({statePatch:{}, mapPatch:{local:{id, name, currentTileId:`${id}_0`,
    tiles:rooms.map((name, i) => ({id:`${id}_${i}`, name, x:i*15, y:0, w:15, h:15}))}}})
  h.result.next = result('dock', 'Harbor', ['East Pier', 'Ferry Steps'])
  expect((await h.run('rebuild')).status).toBe('ready')
  h.result.next = result('market', 'Kabuki Market & Roundabout', ['East Bridge', 'Food Court', 'Upper Walkway', 'South Steps'])
  expect((await h.run('rebuild')).archives.local.map((layer:Bag)=>layer.id)).toEqual(['dock'])
  h.result.next = result('market_redraw', 'Kabuki Market — Hardware & Roundabout Tiers', ['Kabuki Market East Bridge', 'Food Court', 'Upper Walkway', 'West Gate'])
  const rebuilt = await h.run('rebuild')
  expect(rebuilt.state.maps.local.id).toBe('market_redraw')
  expect(rebuilt.archives.local.map((layer:Bag)=>layer.id)).toEqual(['dock'])
  expect((await h.init()).archives.local.map((layer:Bag)=>layer.id)).toEqual(['dock'])
})

test('Analyze does not combine an old reply with a newer user, or silently skip a missed reply', async()=>{
  const h = await harness([...old,msg('u2','user','I leave.'),msg('a2','assistant','The gate closes.'),msg('u3','user','I return.'),msg('a3','assistant','It is summer.')])
  const stopped = await h.run()
  expect(stopped.status).toBe('stale')
  expect(h.requests).toHaveLength(0)
  expect(h.files.get(legacyKey)).toEqual(legacy())
})

test('a changed user action during Analyze cannot commit an otherwise unchanged reply', async()=>{
  const rows = [...old,msg('u2','user','I walk.'),msg('a2','assistant','You stop.')]
  const h = await harness(rows)
  h.result.during = ()=>{ rows[2].content='I do not walk.' }
  const ended = await h.run()
  expect(ended.status).toBe('stale')
  expect(ended.state.analyzedMessageId).toBe('a1')
  expect(ended.internalState.sections.world).toBe(legacy().internalState.sections.world)
})

test('quick consecutive generations process their own completed turn in order, never half the next reply', async()=>{
  const rows = [...old,msg('u2','user','At the market.'),msg('a2','assistant','The market closes.')]
  const h = await harness(rows)
  h.result.during = ()=>{
    delete h.result.during
    rows.push(msg('u3','user','We go home.'))
    h.event('GENERATION_STARTED',{generationId:'g-a3',generationType:'normal'})
    rows.push(msg('a3','assistant','The door opens.'))
    h.event('GENERATION_ENDED',{generationId:'g-a3',generationType:'normal',messageId:'a3'})
  }
  await h.run('auto')
  await h.until(()=>h.notices.some(m=>m.status==='ready' && m.state?.analyzedMessageId==='a3'))
  expect(h.requests.map(r=>JSON.parse(r.messages[1].content).turn.at(-1).content)).toEqual(['The market closes.','The door opens.'])
  expect(h.notices.at(-1)!.internalState.sections.world).toContain('<ct>30</ct>')
  expect(h.notices.some(m=>m.status==='stale')).toBe(false)
})

test('an assistant-only turn does not borrow an already processed user action', async()=>{
  const h = await harness([...old,msg('a2','assistant','The clerk waits.')])
  const status = await h.run()
  expect(status.status).toBe('ready')
  expect(JSON.parse(h.requests[0].messages[1].content).turn).toEqual([{role:'assistant',name:'Narrator',content:'The clerk waits.'}])
})

test('an invalid, interrupted or length-limited update never advances the saved turn', async()=>{
  const h = await harness([...old,msg('u2','user','I wait.'),msg('a2','assistant','The rain stops.')])
  for(const out of [
    {next:{statePatch:{world:{weather:'Clear'}},mapPatch:{movePins:[{scale:'local',name:'Nobody',toTile:'missing'}]}}},
    {next:quiet, finish:'length'},
    {next:quiet, unfinished:true},
  ]) {
    Object.assign(h.result,{finish:undefined,unfinished:false},out)
    expect((await h.run()).status).toBe('error')
    expect(h.writes).toHaveLength(0)
  }
})

test('a trailing player action cannot cause manual Analyze to reuse the old reply', async()=>{
  const h = await harness([...old,msg('u2','user','I have not received a reply yet.')])
  expect((await h.run()).message).toMatch(/no current assistant/i)
  expect(h.requests).toHaveLength(0)
  expect(h.writes).toHaveLength(0)
})

test('explicit Rebuild can recover from broken legacy transcript XML without editing the chat', async()=>{
  const reply = 'Rain stops. <internal_states><state:world><time>Dusk</date></state:world></internal_states>'
  const rows = [msg('u1','user','I look outside.'),msg('a1','assistant',reply)]
  const h = await harness(rows,{})
  const blocked = await h.run()
  expect(blocked.status).toBe('error')
  expect(blocked.message).toMatch(/legacy.*Mismatched XML tag.*Use Rebuild/i)
  expect(h.requests).toHaveLength(0)
  expect(h.writes).toHaveLength(0)
  h.result.next = {statePatch:{world:{fields:{time:'Dusk'}}},mapPatch:{}}
  const recovered = await h.run('rebuild')
  expect(recovered.status).toBe('ready')
  expect(h.requests).toHaveLength(1)
  expect(h.requests[0].messages[1].content).toContain('Rain stops.')
  expect(h.requests[0].messages[1].content).not.toContain('</date>')
  expect(recovered.internalState.sections.world).toContain('<time>Dusk</time>')
  expect(rows[1].content).toBe(reply)
})

test('a malformed new-format record never falls back to its old checkpoint', async()=>{
  const h = await harness([...old,msg('a2','assistant','Go on.')],{[legacyKey]:legacy(),[jsonKey]:{schema:2,state:{chatId:chat}}})
  expect((await h.run()).status).toBe('error')
  expect(h.requests).toHaveLength(0)
  expect(h.writes).toHaveLength(0)
})

test('explicit Rebuild backs up a rejected checkpoint before replacing it', async()=>{
  const broken = {schema:2,state:{chatId:chat}}
  const h = await harness(old,{[legacyKey]:legacy(),[jsonKey]:broken})
  const initial = await h.init()
  expect(initial.error).toMatch(/saved Atlas/i)
  expect(initial.config.connectionId).toBe('selected')
  h.result.next = {statePatch:{world:'<state:world><time>Dusk</date></state:world>'},mapPatch:{}}
  expect((await h.run('rebuild')).status).toBe('error')
  expect(h.writes).toEqual([])
  expect(h.files.get(jsonKey)).toEqual(broken)
  h.result.next = quiet
  expect((await h.run('rebuild')).status).toBe('ready')
  const backup = h.writes.find(path => path.includes('/recovery/'))!
  expect(h.files.get(backup)).toEqual(broken)
  expect(h.writes.filter(path => path === jsonKey)).toEqual([jsonKey])
  expect(h.files.get(legacyKey)).toEqual(legacy())
})
