/** One set of interview questions for the simulator and the state browser. */
export const THOUGHT_QUESTIONS = [
  ['tQ1', 'Q1', "What's your goal right now?"],
  ['tQ2', 'Q2', 'How do you feel about what just happened?'],
  ['tQ3', 'Q3', 'Where is your mind right now?'],
  ['tQ4', 'Q4', 'Why do you care?'],
  ['tQ5', 'Q5', 'If you could speak your mind right now, what would you actually say?'],
] as const

export const CAST_THOUGHTS_RULES = `Thoughts are private in-character simulation answers, not the model's reasoning. Review all five only for NPCs on the final onscreen roster. Exclude the player, departed NPCs and offscreen cast. Answer in the NPC's voice using only their own knowledge. Complete all five fields for new or partial interviews; for quiet or uncertain NPCs use a short situated answer, not a fabricated incident or revelation. Never decide the player character's thoughts, words or choices. Use one short sentence or phrase per answer:
${THOUGHT_QUESTIONS.map(([field, , question]) => `${field}: ${question}`).join('\n')}`
