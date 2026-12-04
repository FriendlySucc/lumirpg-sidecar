/** One set of interview questions for the simulator and the state browser. */
export const THOUGHT_QUESTIONS = [
  ['tQ1', 'Q1', "What's your goal right now?"],
  ['tQ2', 'Q2', 'How do you feel about what just happened?'],
  ['tQ3', 'Q3', 'Where is your mind right now?'],
  ['tQ4', 'Q4', 'Why do you care?'],
  ['tQ5', 'Q5', 'If you could speak your mind right now, what would you actually say?'],
] as const

/** Shared by all passes that author roster rows, not by the RP storyteller. */
export const CAST_AGENDA_RULES = `Act as the author/GM, not the protagonist. For each offscreen NPC set loc to their current private GM position: choose a specific branch-compatible place from role, lore, routine, resources, travel limits and story time. Preserve established facts. If unwitnessed, label the authored place "Simulated:"; keep last confirmed or usual whereabouts distinct. Hidden from the player does not mean unknown to the GM. Use a broader place if only that scale fits.
Write each off-screen agenda as one scalar string with ordered actionable steps, not an array or a vague intention. Example JSON string: "Now: Count the ferry tickets.\\nNext: Reconcile the tally before handover." In why give a concrete motive per action, in corresponding lines ("Now: The fare count fixes the deposit.\\nNext: The relief clerk needs a balanced till."); in end give the trigger for stopping or changing course. In goal name the intended result, not a completed event. Use only what that actor knows. Reuse an established routine on quiet turns; don't invent an incident, steer everyone toward the player, or decide the player's actions.`

export const CAST_PIN_RULES = `NPC pin presence: simulated for a GM-authored position, last_known for historical or usual whereabouts only, confirmed for witnessed or reliably established current presence. Match the roster's place and precision; omit a pin if no tile fits. A pin is not evidence of player knowledge, a visit or an encounter.`

export const CAST_THOUGHTS_RULES = `Thoughts are private in-character simulation answers, not the model's reasoning. Review all five only for NPCs on the final onscreen roster. Exclude the player, departed NPCs and offscreen cast. Answer in the NPC's voice using only their own knowledge. Complete all five fields for new or partial interviews; for quiet or uncertain NPCs use a short situated answer, not a fabricated incident or revelation. Never decide the player character's thoughts, words or choices. Use one short sentence or phrase per answer:
${THOUGHT_QUESTIONS.map(([field, , question]) => `${field}: ${question}`).join('\n')}`
