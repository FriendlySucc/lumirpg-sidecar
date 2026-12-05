import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { Window } from 'happy-dom'
import { renderStateSection } from '../src/state-renderer.js'

describe('native Vexa GFX state renderers', () => {
  let win: Window
  let prevDocument: unknown
  let prevWindow: unknown

  beforeEach(() => {
    win = new Window()
    prevDocument = (globalThis as Record<string, unknown>).document
    prevWindow = (globalThis as Record<string, unknown>).window
    ;(globalThis as Record<string, unknown>).document = win.document
    ;(globalThis as Record<string, unknown>).window = win
  })

  afterEach(() => {
    ;(globalThis as Record<string, unknown>).document = prevDocument
    ;(globalThis as Record<string, unknown>).window = prevWindow
    win.close()
  })

  function render(sectionId: string, raw: string, expanded: string[] = []): HTMLElement {
    const container = win.document.createElement('div') as unknown as HTMLElement
    const expandedCards = new Set<string>(expanded)
    renderStateSection({
      sectionId,
      sectionLabel: sectionId,
      sectionColor: '#c4973c',
      collapsible: ['onscreen', 'offscreen_agendas', 'locations', 'entityMem', 'entity_state', 'thoughts', 'dam', 'pair', 'reputation'].includes(sectionId),
      raw,
      container,
      expandedCards,
      onToggle: () => {},
    })
    return container
  }

  test('Arc shows the next playable beat separately from the private outline', () => {
    const panel = render('arc', '<state:arc><phase>sho</phase><next>Wait for the ferry.</next><spine>Ki → Shō → Ten → Ketsu</spine></state:arc>')
    const rows = [...panel.querySelectorAll('.la-flat-panel')].map(row => row.textContent)
    expect(rows).toEqual(['CURRENT PHASEsho', 'NEXT PLAYABLE BEATWait for the ferry.', 'GM PLANKi → Shō → Ten → Ketsu'])
  })

  test('GM agenda maps the saved fields and lists activities in recorded order', () => {
    const raw = `<state:offscreen_agendas><ent_off><name>Ada</name><loc>Old quay</loc>
      <agenda>- Now: Check the log, twice.\n• Next: Wait for &lt;signal&gt; • If late: Return.</agenda>
      <why>A debt</why><goal>Safe passage</goal><end>Bell rings</end><mood>ParrotMood:uneasy</mood>
      <tfdy>Friday</tfdy><salience>sal:low</salience></ent_off></state:offscreen_agendas>`
    const panel = render('offscreen_agendas', raw, ['offscreen_agendas:Ada'])
    expect(panel.textContent).toContain('GM simulation')
    expect(panel.textContent).toContain('player knowledge')
    expect(Array.from(panel.querySelectorAll('li'), n => n.textContent)).toEqual([
      'Now: Check the log, twice.', 'Next: Wait for <signal>', 'If late: Return.',
    ])
    expect(panel.querySelector('signal')).toBeNull()
    const pairs = Object.fromEntries(Array.from(panel.querySelectorAll('dt'), term => [term.textContent, term.nextElementSibling?.textContent]))
    expect(pairs).toMatchObject({ 'Current location': 'Old quay', Why: 'A debt', Goal: 'Safe passage',
      'End condition / trigger': 'Bell rings', Mood: 'ParrotMood:uneasy', TFDY: 'Friday', Salience: 'sal:low' })
  })

  test('off-screen activities keep each reason directly below its action', () => {
    const raw = `<state:offscreen_agendas><ent_off><name>Iona</name><loc>Simulated: Ferry workshop</loc>
      <agenda>Now: Inspect the winch.\nNext: Test it before departure.</agenda>
      <why>Now: The brake slipped last shift.\nNext: The ferry cannot leave until it clears.</why>
      <goal>Safe departure</goal><end>Inspection passes</end></ent_off></state:offscreen_agendas>`
    const panel = render('offscreen_agendas', raw, ['offscreen_agendas:Iona'])
    const items = Array.from(panel.querySelectorAll('li'), n => n.textContent)
    expect(items).toEqual([
      'Now: Inspect the winch.Why: The brake slipped last shift.',
      'Next: Test it before departure.Why: The ferry cannot leave until it clears.',
    ])
    expect(panel.textContent).not.toContain('needs simulation')
    const legacy = render('offscreen_agendas', '<state:offscreen_agendas><ent_off><name>Iona</name><loc>Unknown</loc></ent_off></state:offscreen_agendas>', ['offscreen_agendas:Iona'])
    expect(legacy.textContent).toContain('needs simulation')
    expect(legacy.querySelector('li')).toBeNull()
  })

  test('off-screen legacy notes are read-only text, with or without a named card', () => {
    const note = 'Iona — counting crates at North Pier to reconcile the tally.'
    const row = '<ent_off><name>Iona</name><loc>North Pier</loc><agenda>Count coils</agenda><why>Stock the ferry</why></ent_off>'
    const legacy = `${note}<![CDATA[ <img src=x>]]><!-- private comment -->`
    const raw = `<state:offscreen_agendas>${legacy}${row}<ledger>private ledger</ledger>Saved follow-up.</state:offscreen_agendas>`
    for (const [xml, expanded, count, notes] of [
      [`<state:offscreen_agendas>${legacy}</state:offscreen_agendas>`, [], 0, ''],
      [raw, [], 1, 'Saved follow-up.'],
      [raw, ['offscreen_agendas:Iona'], 1, 'Saved follow-up.'],
    ] as const) {
      const panel = render('offscreen_agendas', xml, [...expanded])
      const block = panel.querySelector('[aria-label="Legacy off-screen notes"]')
      expect(block?.textContent).toContain(`${note} <img src=x>`)
      if (notes) expect(block?.textContent).toContain(notes)
      expect(panel.querySelectorAll('.la-card')).toHaveLength(count)
      expect(panel.querySelector('img, [contenteditable], textarea')).toBeNull()
      expect(panel.textContent).not.toMatch(/private comment|private ledger/)
      expect(block?.textContent).not.toContain('Count coils')
      if (expanded.length) expect(panel.querySelector('.la-card-body')?.textContent).toContain('Count coils')
    }
  })

  test('legacy single action and incomplete on-screen rows do not acquire a location or plan', () => {
    const raw = `<state:onscreen><ent_on><name>Ada</name><agenda>Wait; listen, then wait.</agenda>
      <parrott>quiet</parrott><residualMood>wary</residualMood><move>Face the gate</move></ent_on></state:onscreen>`
    const panel = render('onscreen', raw, ['onscreen:Ada'])
    expect(Array.from(panel.querySelectorAll('dd'), n => n.textContent)).toEqual(['Wait; listen, then wait.', 'Face the gate', 'quiet', 'wary'])
    expect(panel.querySelector('li')).toBeNull()
    expect(panel.textContent).not.toContain('Current location')
    expect(panel.textContent).not.toContain('End condition')
  })

  test('Pairs renders bidirectional 6-axis bars from emoji matrix when expanded', () => {
    const raw = `<state:pair>
      <pair>
        <names>Jessie↔Kris⠀Lyons</names>
        <mode>mode:warm</mode>
        <dam>E:s⠀L:o⠀Gate:attentive</dam>
        <matrix>🌶️[3,0]⠀🎲[6,0]⠀🤝[11,0]⠀🛠️[10,0]⠀🏠[7,0]⠀🕊️[5,0]⠀😠[3,0]⠀🥊[4,0]⠀❄️[3,0]⠀🪨[4,0]⠀🌫️[3,0]⠀🐍[3,0]</matrix>
        <wall>wall:∅</wall>
      </pair>
    </state:pair>`

    const collapsed = render('pair', raw)
    expect(collapsed.textContent).toContain('Jessie↔Kris Lyons')
    expect(collapsed.textContent).toContain('warm')
    expect(collapsed.querySelectorAll('.la-axis-row').length).toBe(0)

    const expanded = render('pair', raw, ['pair:Jessie↔Kris Lyons'])
    expect(expanded.querySelectorAll('.la-axis-row').length).toBe(6)
    expect(expanded.textContent).toContain('E · s')
    expect(expanded.textContent).toContain('L · o')
    expect(expanded.textContent).toContain('Gate · attentive')
    expect(expanded.textContent).toContain('Friendship')
    expect(expanded.textContent).toContain('11')
    expect(expanded.textContent).toContain('Commitment')
    expect(expanded.textContent).toContain('10')
  })

  test('Dams renders Sluices, Flags, 4-option Filters, and Intent when expanded', () => {
    const raw = `<state:dam>
      <ent_dam>
        <pair>Stefania⠀Nowak→Kris⠀Lyons</pair>
        <sluice>E:sealed⠀L:open</sluice>
        <filters>Soc:c(1)(0)⠀Val:c(1)(0)⠀Comp:c(2)(0)⠀Rel:h(0)(0)</filters>
        <misc>clash:—⠀|⠀T:no</misc>
        <intent>intent:keep⠀a⠀sensible,⠀no-bullshit⠀repeat⠀customer</intent>
      </ent_dam>
    </state:dam>`

    const expanded = render('dam', raw, ['dam:Stefania Nowak→Kris Lyons'])
    expect(expanded.textContent).toContain('DIRECTIONAL')
    expect(expanded.textContent).toContain('SLUICES')
    expect(expanded.textContent).toContain('FLAGS')
    expect(expanded.textContent).toContain('SOCIAL')
    expect(expanded.textContent).toContain('(1)(0)')
    expect(expanded.textContent).toContain('keep a sensible, no-bullshit repeat customer')
    expect(expanded.querySelectorAll('.la-opt-amber').length).toBeGreaterThanOrEqual(4)
    expect(expanded.querySelectorAll('.la-opt-green').length).toBeGreaterThanOrEqual(1)
    expect(expanded.querySelectorAll('.la-opt-red').length).toBeGreaterThanOrEqual(1)
  })

  test('Thoughts renders Q1-Q5 BTS interview cards when expanded', () => {
    const raw = `<state:thoughts>
      <ent_think>
        <name>Roman⠀Carax</name>
        <tQ1>Get⠀back⠀to⠀Carax's⠀Cuts.</tQ1>
        <tQ2>Really⠀glad⠀I⠀got⠀Kris's⠀name.</tQ2>
        <tQ3>Timing⠀the⠀developer⠀bath.</tQ3>
        <tQ4>Good⠀people⠀are⠀hard⠀to⠀spot.</tQ4>
        <tQ5>See⠀you⠀tomorrow,⠀Kris.</tQ5>
      </ent_think>
    </state:thoughts>`

    const expanded = render('thoughts', raw, ['thoughts:Roman Carax'])
    expect(expanded.textContent).toContain('BTS INTERVIEW')
    expect(expanded.querySelectorAll('.la-qa-card').length).toBe(5)
    expect(expanded.textContent).toContain("What's your goal right now?")
    expect(expanded.textContent).toContain("Get back to Carax's Cuts.")
    expect(expanded.textContent).toContain('See you tomorrow, Kris.')
  })

  test('legacy item and wallet markup displays as readable notes', () => {
    const inventory = render('inv', '<state:inv><items><item>Brass compass</item></items><wallet>40 Crowns</wallet></state:inv>')
    expect(inventory.textContent).toContain('Brass compass')
    expect(inventory.textContent).toContain('40 Crowns')
    expect(inventory.textContent).not.toContain('No balances recorded')
  })

  test('inventory groups equipment, packed items and stashes and searches their contents', () => {
    const inventory = render('inv', `<state:inv><inv>Old ferry ticket</inv><wallet><balance><currency>Crowns</currency><amount>0</amount></balance></wallet><items>
      <item><id>coat</id><name>Raincoat</name><placement>equipped</placement><place>Outerwear</place><condition>Patched cuff</condition></item>
      <item><id>satchel</id><name>Canvas satchel</name><category>container</category><placement>stashed</placement><place>Inn locker</place></item>
      <item><id>tonic</id><name>Bitter tonic</name><category>consumable</category><parent>satchel</parent><quantity>3</quantity><note>From the ferry medic</note></item>
    </items></state:inv>`)
    expect(inventory.querySelector('[aria-label="Equipped"]')?.textContent).toContain('Raincoat')
    const stashed = inventory.querySelector('[aria-label="Stashed"]')!
    const bag = stashed.querySelector<HTMLDetailsElement>('details')!
    expect(bag.open).toBe(false)
    expect(bag.querySelector('summary')?.textContent).toContain('1 item')
    bag.querySelector('summary')!.click()
    expect(bag.open).toBe(true)
    expect(bag.textContent).toContain('Inn locker')
    expect(bag.textContent).toContain('×3')
    expect(inventory.textContent).toContain('Old ferry ticket')
    expect(inventory.querySelector('[aria-label="Wallet"]')?.textContent).toContain('0 Crowns')
    const search = inventory.querySelector<HTMLInputElement>('[aria-label="Search inventory"]')!
    search.value = 'ferry medic'
    search.dispatchEvent(new win.Event('input') as unknown as Event)
    expect(inventory.querySelector<HTMLElement>('[aria-label="Equipped"]')?.hidden).toBe(true)
    expect(stashed.querySelectorAll('details[open]')).toHaveLength(2)
    search.value = ''
    search.dispatchEvent(new win.Event('input') as unknown as Event)
    expect(inventory.querySelector<HTMLElement>('[aria-label="Equipped"]')?.hidden).toBe(false)
    expect(stashed.querySelectorAll('details[open]')).toHaveLength(1)
    search.value = 'inn locker'
    search.dispatchEvent(new win.Event('input') as unknown as Event)
    expect(bag.querySelector('details')?.hidden).toBe(false)
    expect(stashed.querySelectorAll('details[open]')).toHaveLength(1)
  })

  test('Inventory slots inspect full item details while Notebook stays flat', () => {
    const longInv = `<state:inv>
      <inv>41⠀eddies,⠀scratched⠀agent⠀(contacts:⠀Jessie,⠀Roman⠀Carax⠀#774-092-118),⠀canvas⠀tote⠀(containing⠀waxed⠀canvas⠀tool⠀wrap:⠀40W⠀reconditioned⠀Japanese⠀soldering⠀iron,⠀micro-bit⠀cassette),⠀Apt⠀3C⠀keycard</inv>
      <titles>Rancho⠀Coronado⠀New⠀Tenant,⠀Kabuki⠀Scrounger</titles>
      <status>Rested⠀(10h⠀sleep),⠀hungry⠀for⠀midday⠀meal</status>
    </state:inv>`

    const invEl = render('inv', longInv)
    expect(invEl.querySelector('.la-card-head')).toBeNull()
    expect(invEl.textContent).toContain('ITEMS')
    expect(invEl.textContent).toContain('TRAITS')
    expect(invEl.textContent).toContain('STATUS')
    expect(invEl.querySelector('.la-inv-currency')?.textContent).toContain('41 eddies')
    const itemMains = Array.from(invEl.querySelectorAll('[aria-label="Backpack slots"] .la-inv-item-main')).map((n) => n.textContent)
    expect(itemMains).toEqual(['Apt 3C keycard', 'canvas tote', 'scratched agent'])
    const slots = Array.from(invEl.querySelectorAll<HTMLButtonElement>('[aria-label="Backpack slots"] .la-inv-item'))
    expect(slots).toHaveLength(3)
    expect(invEl.querySelectorAll('.la-inv-sublist li')).toHaveLength(0)
    slots[1].click()
    expect(slots[1].getAttribute('aria-pressed')).toBe('true')
    expect(slots[0].getAttribute('aria-pressed')).toBe('false')
    expect(invEl.querySelector('.la-inv-inspector')?.textContent).toContain('micro-bit cassette')
    expect(invEl.querySelectorAll('.la-inv-sublist li')).toHaveLength(2)
    slots[2].click()
    expect(invEl.querySelector('.la-inv-inspector')?.textContent).toContain('Roman Carax')
    expect(invEl.textContent).not.toContain('micro-bit cassette')

    const stacked = render('inv', '<state:inv><inv>Health Potion ×2</inv></state:inv>')
    expect(stacked.querySelector('.la-inv-quantity')?.textContent).toBe('×2')
    const wallet = render('inv', '<state:inv><inv>15 gold</inv></state:inv>')
    expect(wallet.querySelector('.la-inv-currency')?.textContent).toContain('15 gold')
    expect(wallet.querySelector('.la-inv-item')).toBeNull()
    const traits = invEl.querySelector('[aria-label="Trait slots"]')!
    expect(traits.querySelectorAll('button')).toHaveLength(2)
    expect(invEl.querySelectorAll('.la-inv-chip')).toHaveLength(2)
    const effects = render('inv', '<state:inv><titles>Night Scout (Buff: +2 Perception; Duration: while outdoors), Local Hero</titles></state:inv>')
    const traitSlots = Array.from(effects.querySelectorAll<HTMLButtonElement>('[aria-label="Trait slots"] button'))
    traitSlots[0].click()
    expect(effects.querySelector('[aria-label="Trait details"]')?.textContent).toContain('+2 Perception')
    expect(effects.querySelector('[aria-label="Trait details"]')?.textContent).toContain('while outdoors')
    traitSlots[1].click()
    expect(effects.querySelector('[aria-label="Trait details"]')?.textContent).toContain('No effect recorded.')
    expect(effects.textContent).not.toContain('+2 Perception')

    const nbRaw = `<state:notebook>
      <ent>[T]⠀12:18⠀PM⠀Nov⠀17:⠀Kris⠀introduced⠀themselves⠀to⠀Roman⠀Carax⠀and⠀swapped⠀comm⠀numbers⠀(#774-092-118)⠀before⠀he⠀headed⠀west⠀into⠀the⠀crowd.</ent>
    </state:notebook>`
    const nbEl = render('notebook', nbRaw)
    expect(nbEl.querySelector('.la-card-head')).toBeNull()
    expect(nbEl.querySelectorAll('.la-nb-row').length).toBe(1)
    expect(nbEl.textContent).toContain('headed west into the crowd.')
  })

  test('Pairs renders fallback stat progress bars for non-Vexa emoji matrices and shortens long badges', () => {
    const raw = `<state:pair>
      <pair>
        <names>Kris — Moonspun Wyrmkin↔Grid</names>
        <mode>BETRAYED / ESTRANGED — Grid expelled Kris</mode>
        <matrix>❤️ 1 | 🔥 1 | ⚡ 5 | 🧠 4</matrix>
        <wall>Grid's jealousy</wall>
      </pair>
    </state:pair>`

    const expanded = render('pair', raw, ['pair:Kris — Moonspun Wyrmkin↔Grid'])
    expect(expanded.querySelector('.la-card-badge')?.textContent).toBe('BETRAYED / ESTRANGED')
    expect(expanded.querySelectorAll('.la-stat-cell').length).toBe(4)
    expect(expanded.querySelectorAll('.la-stat-fill').length).toBe(4)
  })

  test('Reputation renders bidirectional standing progress bar with shortened badge', () => {
    const raw = `<state:reputation>
      <ent_rep>
        <name>Hero's Party</name>
        <standing>Hostile / Severed — Grid expelled Kris hours ago</standing>
      </ent_rep>
      <ent_rep>
        <name>Guild Watch</name>
        <score>+450</score>
        <standing>Trusted</standing>
        <note>Helped clear the east road</note>
      </ent_rep>
    </state:reputation>`

    const expanded = render('reputation', raw, ["reputation:Hero's Party:0", 'reputation:Guild Watch:1'])
    expect(expanded.querySelectorAll('.la-rep-meter').length).toBe(2)
    const badges = Array.from(expanded.querySelectorAll('.la-card-badge')).map((b) => b.textContent)
    expect(badges).toEqual(['Hostile / Severed', 'Trusted'])
    expect(expanded.textContent).toContain('-750 (est.)')
    expect(expanded.textContent).toContain('+450')
    expect(expanded.textContent).toContain('Helped clear the east road')
  })
})
