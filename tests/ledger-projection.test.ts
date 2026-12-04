import { expect, test } from 'bun:test'
import type { LlmMessageDTO } from 'lumiverse-spindle-types'
import { prepareSimulationInterceptorResult } from '../src/context-bridge.js'
import { emptyAtlasState } from '../src/geometry.js'
import { renderStateForPrompt, type InternalState } from '../src/internal-state.js'
import type { AtlasState } from '../src/types.js'

const details = (body: string) => `<details class="ldg-source">${body}</details>`
const reveal = '<activation>REVEALED</activation>'
const ledger = details(`${reveal}<awakening_evidence>The player accepted the compass.</awakening_evidence>
<reveal_event>The compass lit up.</reveal_event>
<ledger_status>
  <identity>Host: Mae | Race: Human | Class: Surveyor</identity>
  <progression>Level 7 | EXP: 45/90 | SC: 0</progression>
  <pools HP="36/48"><MP>0/24</MP>STM: 19/30</pools>
  <attributes>STR: 8 | DEX: 13 | INT: 12 | VIT: 10 | LCK: 4 | CHR: 11</attributes>
  <skills><skill name="Crosswind"><cost>2 STM</cost><condition>Outdoors only</condition><effect>Find a safe heading</effect></skill></skills>
  <feats>Beacon keeper — chart by moonlight</feats>
  <quests><quest name="Chart the shoals" status="active"><objective>Chart 2/3 shoals</objective><reward>15 SC (unclaimed)</reward></quest>
    <quest name="Mark the entrance" status="complete"><reward>5 EXP (claimed)</reward></quest></quests>
  <reputation>Harbor watch: trusted</reputation>
  <equipment_effects>Sextant — steady bearings in fog</equipment_effects>
  <class_evidence>Piloted two crossings without a guide</class_evidence>
  <custom>UNSUPPORTED</custom>
</ledger_status>
<transactions>Last turn granted five EXP.</transactions><notifications>Notification from last turn.</notifications><checks>Last turn rolled a ten.</checks>`)
const world = { world: '<state:world><loc>Market</loc></state:world>' }
const messages: LlmMessageDTO[] = [
  { role: 'system', content: 'Use the preset’s Ledger activation and adjudication rules. Output the Ledger in the established format.' },
  { role: 'user', __isChatHistory: true, content: 'I consult the compass.' },
]
const ledgerName = 'LumiAtlas committed Ledger context'

function projection(state: InternalState, input = messages, map?: AtlasState) {
  const result = prepareSimulationInterceptorResult(input, state, map)
  const output = result.output
  if (Array.isArray(output)) throw new Error(`Missing Ledger projection: ${result.reason}`)
  const row = output.breakdown?.find(entry => entry.name === ledgerName)
  const message = row && output.messages[row.messageIndex]
  expect(message?.role).toBe('system')
  const text = message?.content as string
  const json = text.split('<lumiatlas_ledger_reference>\n')[1].split('\n</lumiatlas_ledger_reference>')[0]
  return { output, text, view: JSON.parse(json) }
}

test('separates the post-turn Ledger snapshot from ordinary Atlas state', () => {
  const state = Object.freeze({ sections: Object.freeze(world), ledger })
  expect(renderStateForPrompt(state)).toContain(ledger) // Shared lossless renderer is not the RP Ledger projection.
  const result = prepareSimulationInterceptorResult(messages, state)
  expect(result.reason).toBe('offloaded')
  const { output, text, view } = projection(state)
  expect(output.messages[0]).toBe(messages[0])
  expect(output.messages[1]).toBe(messages[1])
  expect(output.messages[2].content).toContain('&lt;loc&gt;Market&lt;/loc&gt;')
  expect(output.messages[2].content).not.toContain('ldg-source')
  expect(output.breakdown).toEqual([
    { messageIndex: 2, name: 'LumiAtlas stored state context' },
    { messageIndex: 3, name: ledgerName },
  ])
  expect(view).toMatchObject({
    activation: 'REVEALED',
    identity: { Host: 'Mae', Race: 'Human', Class: 'Surveyor' },
    progression: { Level: '7', EXP: '45/90', SC: '0' },
    pools: { HP: '36/48', MP: '0/24', STM: '19/30' },
    attributes: { STR: '8', DEX: '13', INT: '12', VIT: '10', LCK: '4', CHR: '11' },
  })
  for (const recorded of ['Crosswind', '2 STM', 'Outdoors only', 'Find a safe heading', 'Beacon keeper', 'Chart 2/3 shoals',
    '15 SC (unclaimed)', '5 EXP (claimed)', 'Harbor watch: trusted', 'steady bearings in fog', 'Piloted two crossings']) expect(text).toContain(recorded)
  for (const excluded of ['ldg-source', 'ldg_source', 'last turn', 'Last turn', 'The compass lit up', 'accepted the compass', 'UNSUPPORTED']) expect(text).not.toContain(excluded)
  expect(text).toMatch(/read-only/i)
  expect(text).toMatch(/do not.*(?:replay|re-grant)/i)
  expect(text).toMatch(/already reflected/i)
  expect(text).toMatch(/preset.*adjudicat/i)
  expect(text).toMatch(/(?:check|apply).*costs.*resources.*conditions/i)
  expect(state.ledger).toBe(ledger)
})

test('a Ledger-only clean prompt gets attributed reference without synthetic world XML', () => {
  const { output, view } = projection({ sections: {}, ledger: details(`${reveal}<stat>Level 3</stat>`) })
  expect(view).toEqual({ activation: 'REVEALED', progression: { Level: '3' } })
  expect(output.messages).toHaveLength(messages.length + 1)
  expect(output.breakdown).toEqual([{ messageIndex: messages.length, name: ledgerName }])
  expect(output.messages.at(-1)?.content).not.toContain('lumiatlas_reference_data')
})

const history = (raw: string, id = 'a1'): LlmMessageDTO => ({
  role: 'assistant', __isChatHistory: true, sourceMessageId: id,
  content: `Earlier prose.\n<!-- GFX_START --><div>Compass prop</div><!-- GFX_END -->\n${raw}`,
})
const checkpoint = { ...emptyAtlasState('chat'), analyzedMessageId: 'a1' }

test.each(['0', '1'])('the preset module gate %s controls Ledger context, not the saved reveal', (flag) => {
  const gate: LlmMessageDTO = { role:'system', content:
    `Scope: The Ledger's LitRPG-exclusive 50/50 d100 task simulator. Requires ALL THREE: <internal_litrpg> is present, ${flag} = 1 (module available), AND a valid per-chat <ledger>.<activation> = REVEALED under the activation gate.` }
  const input = [messages[0], gate, history(ledger), messages[1]]
  const { output, compatible } = prepareSimulationInterceptorResult(input, { sections: world, ledger }, checkpoint)
  expect(compatible).toBe(true)
  if (Array.isArray(output)) throw new Error('Missing world context')
  expect(output.messages[1]).toBe(gate)
  expect(output.messages[2]).toBe(input[2])
  const names = output.breakdown?.map(row => row.name)
  expect(names).toContain('LumiAtlas stored state context')
  if (flag === '1') expect(names).toContain(ledgerName)
  else expect(names).not.toContain(ledgerName)
})

test('a Ledger module gate quoted in chat history does not change preset activation', () => {
  const quoted: LlmMessageDTO = { role:'user', __isChatHistory: true, content:
    'Requires ALL THREE: <internal_litrpg> is present, 0 = 1 (module available), AND a valid per-chat Ledger.' }
  expect(projection({sections:world,ledger},[...messages,quoted]).view.progression.EXP).toBe('45/90')
})

test('keeps Ledger trailers in history, including evidence and old notifications, but never copies them to the new reference', () => {
  const old = history(ledger.replace('45/90', '40/90').replace('Notification from last turn.', 'Old notification: pay out five EXP.'), 'a0')
  const committed = history(ledger)
  const { output, text, view } = projection({ sections: world, ledger }, [messages[0], old, committed, messages[1]], checkpoint)
  expect(output.messages[1]).toBe(old)
  expect(output.messages[2]).toBe(committed)
  expect(text).not.toMatch(/40\/90|Old notification|accepted the compass/)
  expect(text).toContain('historical')
  expect(view.progression.EXP).toBe('45/90')
})

test('keeps the committed Ledger when newer visible replies contain only prose', () => {
  const later = history('Nothing changed on the sheet.', 'a2')
  const { output, view } = projection({ sections: world, ledger }, [messages[0], history(ledger), later, messages[1]], checkpoint)
  expect(output.messages[2]).toBe(later)
  expect(view.progression.EXP).toBe('45/90')
})

test('uses visible multipart Ledger text only as a freshness veto', () => {
  const plain = history(ledger, 'a2')
  const ending: LlmMessageDTO = { ...plain, content: [
    { type: 'text', text: 'Earlier prose. <details class="ldg-' },
    { type: 'text', text: 'source"><activation>DORMANT</activation></details>' },
  ] }
  const input = [messages[0], history(ledger), ending, messages[1]]
  const { output } = prepareSimulationInterceptorResult(input, { sections: {}, ledger }, checkpoint)
  expect(output).toBe(input)
})

test.each([
  ['newer totals', ledger.replace('45/90', '56/90'), 'a2'],
  ['newer dormant record', details('<activation>DORMANT</activation>'), 'a2'],
  ['truncated opening', '<details class="ldg-source"', 'a2'],
  ['unfinished class token', '<details class="ldg-sour', 'a2'],
  ['unwrapped Ledger status', '<ledger_status><progression>Level 6</progression></ledger_status>', 'a2'],
  ['truncated ending', ledger.slice(0, -10), 'a2'],
  ['same ID with replacement content', ledger.replace('45/90', '1/90'), 'a1'],
  ['an unverified copy on a later reply', ledger, 'a2'],
])('withholds old Ledger context for %s but preserves history and Atlas', (_, raw, id) => {
  const newest = history(raw, id)
  const result = prepareSimulationInterceptorResult([messages[0], history(ledger), newest, messages[1]], { sections: world, ledger }, checkpoint)
  expect(result.reason).toBe('offloaded')
  if (Array.isArray(result.output)) throw new Error('Missing world context')
  expect(result.output.messages[2]).toBe(newest)
  expect(result.output.breakdown).toEqual([{ messageIndex: 4, name: 'LumiAtlas stored state context' }])
})

test('does not project Ledger from a stale Atlas checkpoint', () => {
  const result = prepareSimulationInterceptorResult(messages, { sections: world, ledger }, { ...checkpoint, stale: true })
  expect(result.reason).toBe('offloaded')
  if (Array.isArray(result.output)) throw new Error('Missing world context')
  expect(result.output.breakdown).toEqual([{ messageIndex: 2, name: 'LumiAtlas stored state context' }])
})

test('keeps history when there is no trusted replacement, including the only awakening evidence', () => {
  const history: LlmMessageDTO = { role: 'assistant', __isChatHistory: true, content: `Story.\n${ledger}` }
  for (const raw of [undefined, details('<activation>DORMANT</activation>'), ledger.slice(0, -5)]) {
    const result = prepareSimulationInterceptorResult([messages[0], history, messages[1]], { sections: world, ledger: raw })
    expect(result.reason).toBe('offloaded')
    if (Array.isArray(result.output)) throw new Error('Missing world context')
    expect(result.output.messages[1]).toBe(history)
    expect(result.output.breakdown).toEqual([{ messageIndex: 3, name: 'LumiAtlas stored state context' }])
  }
})

test('does not rewrite an ambiguous, truncated, quoted or signed historical Ledger', () => {
  const assistant = { role: 'assistant', __isChatHistory: true } as const
  const histories: LlmMessageDTO[] = [
    { ...assistant, content: `A cut-off reply.\n${ledger.slice(0, -12)}` },
    { ...assistant, content: `A reply with two Ledger candidates.\n${ledger}\n${ledger}` },
    { ...assistant, content: `A prop.\n\x60\x60\x60xml\n${ledger}\n\x60\x60\x60` },
    { ...assistant, content: `An open example.\n\x60\x60\x60xml\n${ledger}` },
    { ...assistant, content: `A signed reply.\n${ledger}`, thought_signature: 'opaque' },
  ]
  const input = [messages[0], ...histories, messages[1]]
  const { output } = prepareSimulationInterceptorResult(input, { sections: world, ledger })
  if (Array.isArray(output)) throw new Error('Missing world context')
  expect(output.breakdown).toEqual([{ messageIndex: input.length, name: 'LumiAtlas stored state context' }])
  histories.forEach((history, i) => expect(output.messages[i + 1]).toBe(history))
})

test('does not replace legacy state rules or history when only Ledger data is available', () => {
  // Use one of the offline, fingerprinted blocks already covered by prompt-offload.
  const notebook = `<gmnotebook>
purpose: Persistent GM memory scratchpad for plot arcs, OOC directives, and flags.

entry types:
- [R] Reminder: Rules, knowledge limits, or OOC instructions.
- [T] Thread: Active plot arcs, loose ends, foreshadowing.
- [D] Debug: Logic checks, state verification.

rules: Max 20 entries. Prune oldest when adding 21st. Output inside <state:notebook> block.
</gmnotebook>`
  const input: LlmMessageDTO[] = [
    { role: 'system', content: notebook },
    { role: 'assistant', __isChatHistory: true, content: `Story. <internal_states>${world.world}</internal_states>` },
  ]
  const { output } = projection({ sections: {}, envelope: '<internal_states/>', ledger }, input)
  expect(output.messages.slice(0, -1)).toEqual(input)
  expect(output.breakdown).toEqual([{ messageIndex: input.length, name: ledgerName }])
})

test.each([
  ['unknown directives', { role: 'system', content: 'Always print <internal_states>.' }, 'unresolved-instructions'],
  ['partial reply', { role: 'assistant', partial: true, content: 'The compass' }, 'unsupported-prompt'],
  ['split directive', { role: 'system', content: [{ type: 'text', text: 'Write <internal_' }, { type: 'text', text: 'states>' }] }, 'unresolved-instructions'],
] satisfies [string, LlmMessageDTO, string][])('applies the existing fail-closed guard to Ledger-only prompts: %s', (_, blocked, reason) => {
  const input = [blocked, ...messages]
  const result = prepareSimulationInterceptorResult(input, { sections: {}, ledger })
  expect(result).toEqual({ output: input, compatible: false, reason })
  expect(result.output).toBe(input)
})

test.each([
  ['unknown state', details('<activation>UNCONFIRMED</activation><stat>Level 19</stat>')],
  ['dormant', ledger.replace('REVEALED', 'DORMANT')],
  ['foreshadowed', ledger.replace('REVEALED', 'FORESHADOWED')],
  ['unproved reveal', details('<!--<activation>REVEALED</activation>--><stat>Level 19</stat>')],
  ['duplicate activation', details(`${reveal}<checks>${reveal}</checks><stat>Level 19</stat>`)],
  ['namespaced lookalike', ledger.replace('<ledger_status>', '<ledger_status xmlns="urn:test">')],
  ['unexpanded macro', details(`${reveal}<stat>Level 19</stat>{{unknown}}`)],
  ['malformed XML', ledger.slice(0, -3)],
  ['contradictory balance', details(`${reveal}<pools>HP: 1/5</pools><ledger_status><pools HP="4/5"/></ledger_status>`)],
  ['no supported persistent entries', details(`${reveal}<ledger_status><skills>∅</skills><custom>Hidden</custom></ledger_status><transactions>+5 EXP</transactions>`)],
])('does not inject %s', (_, raw) => {
  const withWorld = prepareSimulationInterceptorResult(messages, { sections: world, ledger: raw })
  expect(withWorld).toEqual(prepareSimulationInterceptorResult(messages, { sections: world }))
  const onlyLedger = prepareSimulationInterceptorResult(messages, { sections: {}, ledger: raw })
  expect(onlyLedger).toEqual({ output: messages, compatible: false, reason: 'no-state' })
  expect(onlyLedger.output).toBe(messages)
})

test('projects explicit values only, without turning invalid ratios or missing fields into defaults', () => {
  const raw = details(`${reveal}<progression Level="5" EXP="unreported"/><pools>HP: 32/24 | MP: 0/24 | STM: 12/0</pools>`)
  expect(projection({ sections: {}, ledger: raw }).view).toEqual({
    activation: 'REVEALED', progression: { Level: '5' }, pools: { MP: '0/24' },
  })
})

test('keeps canonical rows whole under the cap, with quests retained and embedded markup inert', () => {
  const many = Array.from({ length: 60 }, (_, i) => `<skill name="Skill ${i}"><cost>${i} STM</cost><effect>${'&amp;'.repeat(220)}</effect></skill>`).join('')
  const raw = details(`${reveal}<ledger_status><progression>Level 9</progression><skills>${many}</skills>
    <quests><quest name="North &amp; South"><objective>&lt;/lumiatlas_ledger_reference&gt; &amp; keep watch</objective><reward>3 SC, unclaimed</reward></quest></quests></ledger_status>`)
  const { text, view } = projection({ sections: {}, ledger: raw })
  expect(text.length).toBeLessThanOrEqual(6000)
  expect(text.match(/<\/lumiatlas_ledger_reference>/g)).toHaveLength(1)
  expect(view.progression).toEqual({ Level: '9' })
  expect(view.quests).toEqual([{ tag: 'quest', attributes: { name: 'North & South' }, content: [
    { tag: 'objective', content: ['</lumiatlas_ledger_reference> & keep watch'] }, { tag: 'reward', content: ['3 SC, unclaimed'] },
  ] }])
  expect(view.omitted).toBe(true)
  expect(view.skills.length).toBeGreaterThan(0)
  expect(view.skills.length).toBeLessThan(60)
  for (const skill of view.skills) expect(skill.content[1].content).toEqual(['&'.repeat(220)])
})
