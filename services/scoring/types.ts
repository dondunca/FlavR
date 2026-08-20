export type ComponentKey =
  | 'food_quality'
  | 'local_love'
  | 'consistency'
  | 'momentum'
  | 'value'
  | 'independence'
  | 'editorial'

export type PenaltyKey =
  | 'chain'
  | 'tourist_trap'
  | 'hype_vs_quality'
  | 'sentiment_decline'
  | 'suspicious_reviews'
  | 'reddit_overrated'

/**
 * One weighted component of the score.
 *
 * `contribution` is stored, not recomputed at read time, so the admin
 * dashboard's "most influential signals" is a decomposition of the actual
 * number rather than a re-derivation that could drift from it.
 */
export interface ScoreComponent {
  key: ComponentKey
  label: string
  /** Subscore on 0–100, before weighting. */
  raw: number
  /** Weight in points of the final 100. */
  weight: number
  /** raw × weight / 100. Components sum to `baseScore`. */
  contribution: number
  /** Human-readable account of what drove this subscore. */
  explanation: string
}

export interface AppliedPenalty {
  key: PenaltyKey
  label: string
  /** Negative number of points removed. */
  points: number
  reason: string
}

export interface ScoreBreakdown {
  restaurantId: string
  weightsVersion: string
  components: ScoreComponent[]
  /** Weighted sum of components, 0–100, before penalties. */
  baseScore: number
  penalties: AppliedPenalty[]
  /**
   * Weighted components plus penalties, before calibration and **unclamped** —
   * a heavily-penalised restaurant is legitimately negative here. Kept so the
   * admin dashboard can audit the arithmetic, and so penalty adjustments (the
   * chain-opt-in waiver) stay correct rather than working off a floored value.
   */
  rawScore: number
  /** Published score: `rawScore` mapped through the calibration curve. */
  rouletteScore: number
  /**
   * Share of the weight model that had evidence behind it, 0–1.
   *
   * 1 means every component was scoreable. Below that, components were dropped
   * for want of a configured source and the remaining weights were
   * renormalised — the score is still on a 0–100 scale, but it rests on less.
   * Surfaced so the UI can qualify a number rather than implying a confidence
   * the evidence does not support.
   */
  evidenceCoverage: number
  computedAt: string
}

/** Ranked drivers for the admin dashboard and the "why this?" sheet. */
export interface SignalInfluence {
  label: string
  points: number
  detail: string
}
