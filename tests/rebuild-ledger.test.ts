import { expect, test } from 'bun:test'
import { emptyAtlasState } from '../src/geometry.js'
import { buildLedgerStage } from '../src/rebuild-ledger.js'

const details = (body: string) => `<details class="ldg-source">${body}</details>`
const reveal = '<activation>REVEALED</activation>'
const ledger = details(`${reveal}\r\n<awakening_evidence>Player confirmed</awakening_evidence><reveal_event>Gate opened</reveal_event>
<ledger_status><progression>Level 3 | EXP: 12/50</progression><skills>Survey</skills></ledger_status>
<!-- earlier formatting --> <transactions>+2 EXP already applied</transactions><notifications>∅</notifications><checks>∅</checks>`)
const receipt = '{"ledger":"unchanged"}'

test('auditing confirmed post-turn entries preserves the exact Ledger and grouped draft', () => {
  const stage = buildLedgerStage(ledger)!
  const draft = { state: { sections: { world: '<state:world/>' }, envelope: '<internal_states><state:world/></internal_states>', ledger }, map: emptyAtlasState('audit') }
  expect(stage.source).toBe(ledger)
  expect(stage.prompt).toContain(receipt)
  expect(stage.apply(draft, receipt)).toBe(draft)
  expect(stage.apply(draft, JSON.stringify({ ledger }))).toBe(draft)
  expect(draft.state.ledger).toBe(ledger)
})

test.each([
  ['missing', undefined], ['empty', '  '], ['enabled setting', '{"ledgerEnabled":true}'],
  ['dialogue', `The Ledger is REVEALED. ${ledger}`], ['setting reference', `<background>${ledger}</background>`],
  ['template lifecycle', details('<activation>[DORMANT | FORESHADOWED | REVEALED]</activation>')],
  ['unexpanded preset', details(`${reveal}{{getvar::litrpgTemplate}}`)],
  ['bare record without activation', details('<ledger_status><skills>Survey</skills></ledger_status>')],
  ['comment', details(`<!--${reveal}-->`)], ['escaped markup', details('&lt;activation&gt;REVEALED&lt;/activation&gt;')],
  ['CDATA is not an element', details(`<![CDATA[${reveal}]]>`)],
  ['lifecycle buried in entry', details(`<transactions>${reveal}</transactions>`)],
  ['non-scalar activation', details('<activation>REVEALED<note/></activation>')],
  ['duplicate activation in entries', details(`${reveal}<checks>${reveal}</checks>`)],
  ['nested details', details(`${reveal}<details/>`)], ['two envelopes', ledger + ledger],
  ['prefix lookalike', ledger.replace('ldg-source', 'not-ldg-source')],
  ['attribute value lookalike', ledger.replace('class="ldg-source"', `title=' class="ldg-source"'`)],
  ['wrong case', ledger.replace('class=', 'CLASS=')], ['missing close', ledger.slice(0, -10)],
  ['undefined namespace prefix', details(`${reveal}<other:entry/>`)],
  ['illegal XML spacing', ledger.replace(' class=', '\u00a0class=')],
  ['malformed XML comment', details(`${reveal}<!-- bad --->`)],
  ['DTD', `<!DOCTYPE details>${ledger}`], ['declared entity', `<!ENTITY x "REVEALED">${ledger}`],
  ['bad character reference', details('<activation>REVEALED&#0;</activation>')],
  ...['', 'ABSENT', 'DORMANT', 'FORESHADOWED', 'revealed', 'REVEALED later'].map(s => [`activation ${s}`, ledger.replace('REVEALED', s)]),
])('does not schedule an audit for %s', (_, raw) => {
  expect(buildLedgerStage(raw)).toBeUndefined()
})

test('a simple legacy stat is already canon; the gate does not require inventing a full status sheet', () => {
  const minimal = details(`${reveal}<stat>Level 3</stat>`)
  const stage = buildLedgerStage(minimal)!
  const draft = { state: { sections: {}, ledger: minimal }, map: emptyAtlasState('legacy') }
  expect(stage.apply(draft, JSON.stringify({ ledger: minimal }))).toBe(draft)
})

test('matches real class tokens and decoded scalar text without trusting comments or CDATA markup', () => {
  const raw = `<details title='A > B' class='card ldg-source old'><activation> R&#69;<!--old--><![CDATA[VEA]]>LED </activation><stat>Level 2</stat></details>`
  expect(buildLedgerStage(raw)?.source).toBe(raw)
  expect(buildLedgerStage(details('<activation><![CDATA[R&#69;VEALED]]></activation>'))).toBeUndefined()
})

test('rejects malformed, ambiguous, or out-of-scope responses without changing the draft', () => {
  const stage = buildLedgerStage(ledger)!
  const draft = { state: { sections: {}, ledger }, map: emptyAtlasState('audit') }
  const before = structuredClone(draft)
  for (const raw of [ '', '{}', '[]', 'null', 'true', `Here: ${receipt}`, '```json\n' + receipt + '\n```', receipt + '{}',
    '{"ledger":null}', '{"ledger":"unchanged",}', '{"ledger":{},"ledger":"unchanged"}', '{"ledger":"unchanged","statePatch":{}}',
    ...['DORMANT', ledger.replace('REVEALED', 'DORMANT'), ledger.replace('Level 3', 'Level 4'), ledger.replace('Survey', ''),
      ledger.replace('<checks>∅', '<checks>New roll'), ledger.replace('\r\n', '\n')].map(value => JSON.stringify({ ledger: value })),
  ]) expect(() => stage.apply(draft, raw)).toThrow()
  expect(draft).toEqual(before)
})

test('a cached audit cannot create, reactivate, or restore a replaced Ledger', () => {
  const stage = buildLedgerStage(ledger)!
  for (const other of [undefined, ledger.replace('REVEALED', 'DORMANT'), ledger.replace('Survey', 'Climb')]) {
    const draft = { state: { sections: {}, ledger: other }, map: emptyAtlasState('audit') }
    expect(() => stage.apply(draft, receipt)).toThrow(/source/i)
    expect(draft.state.ledger).toBe(other)
  }
})
