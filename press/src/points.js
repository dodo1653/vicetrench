// Points: what one trophy / achievement is worth.
//   PlayStation: bronze 15, silver 30, gold 90, platinum 300
//   Xbox: gamerscore x 1.5
//   Rarity bonus: earned by fewer than 5% of players (when the platform reports it) doubles it.
// A round's SOL is split by the points earned since the last paid round, so these numbers only set each player's share.
export const GRADE_POINTS = { bronze: 15, silver: 30, gold: 90, platinum: 300 }
export const XBOX_MULT = 1.5
export const RARE_PCT = 5
export const GRADES = ['bronze', 'silver', 'gold', 'platinum']

// an Xbox achievement's grade, for the board's counts only (points come from its gamerscore)
export const xboxGrade = (gs) => (gs >= 50 ? 'gold' : gs >= 25 ? 'silver' : 'bronze')

export function pointsOf(platform, t) {
  const base = platform === 'xbox' ? Math.round((+t.gamerscore || 0) * XBOX_MULT) : GRADE_POINTS[t.grade] || 0
  const rare = t.rarity != null && t.rarity !== '' && Number.isFinite(+t.rarity) && +t.rarity < RARE_PCT
  return rare ? base * 2 : base
}
