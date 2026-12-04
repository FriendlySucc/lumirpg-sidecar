import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { renderLedgerMenu } from '../src/ledger-menu.js'

const fullLedger = `<details class="ldg-source">
  <activation>REVEALED</activation>
  <awakening_evidence>The compass answered.</awakening_evidence>
  <reveal_event>The tide gate opened.</reveal_event>
  <ledger_status>
    <identity>Host: Iona Vale | Race: Marshkin | Class: Tidewarden Tier II</identity>
    <progression>Level: 7 | EXP: 45/90 | SC: 0</progression>
    <pools>HP: 36/48 | MP: 0/24 | STM: 19/30</pools>
    <attributes>STR: 8 | DEX: 13 | INT: 12 | VIT: 10 | LCK: 4 | CHR: 11</attributes>
    <skills>Sounding line, Uncommon, Tier II, 35%, sense hidden channels</skills>
    <feats>Beacon keeper — chart by moonlight</feats>
    <reputation>Harbor watch: trusted</reputation>
    <quests>The silent buoy — chart three shoals, 2/3 surveyed, return at low tide, 15 SC unclaimed</quests>
    <equipment_effects>Copper sextant — steady bearings in fog</equipment_effects>
    <class_evidence>Piloted two crossings without a guide</class_evidence>
  </ledger_status>
  <transactions>Received 5 EXP for mapping the inlet.</transactions>
  <notifications>The beacon is lit.</notifications>
  <checks>Navigation check passed.</checks>
</details>`

const pages = ['Overview', 'Abilities', 'Quests', 'This turn'] as const

let win: Window
let previousDocument: PropertyDescriptor | undefined

beforeEach(() => {
  win = new Window()
  previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: win.document })
})

afterEach(() => {
  if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
  else Reflect.deleteProperty(globalThis, 'document')
  win.close()
})

function mount(source = fullLedger) {
  const root = new win.DOMParser().parseFromString(source, 'application/xml').documentElement
  const menu = renderLedgerMenu(root as unknown as Element)
  document.body.append(menu)
  return menu
}

function button(menu: HTMLElement, name: string) {
  const control = [...menu.querySelectorAll('button')].find(node => node.textContent?.trim().toLowerCase() === name.toLowerCase())
  if (!control) throw new Error(`Missing Ledger navigation button ${name}`)
  return control
}

function visibleText(menu: HTMLElement) {
  const copy = menu.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[hidden], [aria-hidden="true"]').forEach(node => node.remove())
  copy.querySelectorAll('details:not([open]) > :not(summary)').forEach(node => node.remove())
  return (copy.textContent ?? '').replace(/\s+/g, ' ')
}

describe('Ledger menu', () => {
  test('opens on the host sheet and switches between all four views', () => {
    const menu = mount()
    pages.forEach(name => expect(button(menu, name).disabled).toBe(false))
    const overview = visibleText(menu)
    for (const value of ['Iona Vale', 'Marshkin', 'Tidewarden Tier II', 'STR', 'DEX', 'INT', 'VIT', 'LCK', 'CHR']) expect(overview).toContain(value)
    expect(overview).not.toContain('Received 5 EXP')
    const views = pages.map(page => {
      button(menu, page).click()
      return visibleText(menu)
    })
    expect(views[1]).toContain('Sounding line')
    expect(views[1]).toContain('Beacon keeper')
    expect(views[2]).toContain('The silent buoy')
    expect(views[2]).toContain('15 SC unclaimed')
    for (const value of ['Received 5 EXP', 'The beacon is lit.']) expect(views[3]).toContain(value)
    for (const value of ['sense hidden channels', 'Harbor watch', 'Copper sextant', 'steady bearings in fog', 'Piloted two crossings']) expect(views.join(' ')).toContain(value)
    button(menu, 'Overview').click()
    expect(visibleText(menu)).toBe(overview)
  })

  test.each([
    ['Overview', 'Awakening', ['The compass answered.', 'The tide gate opened.']],
    ['This turn', 'Checks', ['Navigation check passed.']],
  ] as const)('%s reveals and folds its %s records', (page, title, records) => {
    const menu = mount()
    button(menu, page).click()
    const summary = [...menu.querySelectorAll('summary')].find(node => node.textContent === title)!
    for (const record of records) expect(visibleText(menu)).not.toContain(record)
    summary.click()
    for (const record of records) expect(visibleText(menu)).toContain(record)
    summary.click()
    for (const record of records) expect(visibleText(menu)).not.toContain(record)
  })

  test('keyboard navigation wraps, moves focus and selects only the linked panel in the active menu', () => {
    const menu = mount()
    const second = mount()
    button(menu, 'Overview').focus()
    for (const [key, target] of [['ArrowLeft', 'This turn'], ['ArrowRight', 'Overview'], ['End', 'This turn'], ['Home', 'Overview'], ['ArrowRight', 'Abilities']]) {
      document.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event)
      const selected = button(menu, target)
      expect(document.activeElement).toBe(selected)
      expect([...menu.querySelectorAll('[role="tab"][aria-selected="true"]')]).toEqual([selected])
      expect([...menu.querySelectorAll('[role="tab"][tabindex="0"]')]).toEqual([selected])
      const panel = document.getElementById(selected.getAttribute('aria-controls')!)!
      expect(panel.getAttribute('aria-labelledby')).toBe(selected.id)
      expect([...menu.querySelectorAll('[role="tabpanel"]:not([hidden])')]).toEqual([panel])
    }
    expect(button(second, 'Overview').getAttribute('aria-selected')).toBe('true')
  })

  test('reports exact attribute values, level, currency and bounded progress including zero', () => {
    const menu = mount()
    for (const [label, value] of Object.entries({Level: '7', SC: '0', STR: '8', DEX: '13', INT: '12', VIT: '10', LCK: '4', CHR: '11'})) {
      const key = [...menu.querySelectorAll('span')].find(node => node.textContent === label)!
      expect(key.nextElementSibling?.textContent).toBe(value)
    }
    const meters = [...menu.querySelectorAll('progress')].map(bar => [bar.getAttribute('aria-label'), bar.value, bar.max])
    expect(meters).toEqual([['EXP', 45, 90], ['HP', 36, 48], ['MP', 0, 24], ['STM', 19, 30]])
  })

  test('preserves unbounded or invalid quantities as text without a misleading bar', () => {
    const source = fullLedger.replace('45/90', 'unreported').replace('36/48', '12/0').replace('0/24', '48/24').replace('19/30', '-3/30')
    const menu = mount(source)
    expect(menu.querySelectorAll('progress')).toHaveLength(0)
    for (const raw of ['unreported', '12/0', '48/24', '-3/30']) expect(visibleText(menu)).toContain(raw)
  })

  test('keeps long and markup-shaped record text inert and complete', () => {
    const long = 'tidemark'.repeat(110) + ' FINAL SOUNDING'
    const source = fullLedger.replace('The beacon is lit.', `&lt;img src=x onerror=ledgerProbe()&gt; ${long}`)
    const menu = mount(source)
    button(menu, 'This turn').click()
    expect(visibleText(menu)).toContain('<img src=x onerror=ledgerProbe()>')
    expect(visibleText(menu)).toContain(long)
    expect(menu.querySelector('img[src="x"], [onerror], script')).toBeNull()
  })

  test('missing and empty records remain navigable without invalid meter values', () => {
    const menu = mount('<details class="ldg-source"><activation>REVEALED</activation><ledger_status><skills>∅</skills></ledger_status></details>')
    for (const name of pages) {
      button(menu, name).click()
      expect(visibleText(menu)).not.toMatch(/NaN|undefined|\[object Object\]/)
      expect(menu.querySelector('progress, meter, [role="progressbar"], [role="meter"]')).toBeNull()
    }
  })
})
