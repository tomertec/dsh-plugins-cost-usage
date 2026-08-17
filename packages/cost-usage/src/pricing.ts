import type {
  PriceResult,
  PricingRates,
  PricingRule,
  PricingRuleInput,
  UsageBuckets,
} from './types.ts'

const RATE_KEYS = [
  'inputUsdPerMillion',
  'outputUsdPerMillion',
  'cacheReadUsdPerMillion',
  'cacheWriteUsdPerMillion',
] as const satisfies readonly (keyof PricingRates)[]

/** Validate and normalize one user-supplied pricing rule. */
export function normalizePricingRule(input: PricingRuleInput): PricingRuleInput {
  const providerPattern = normalizePattern(input.providerPattern, 'providerPattern')
  const modelPattern = normalizePattern(input.modelPattern, 'modelPattern')
  const rates: Partial<Record<(typeof RATE_KEYS)[number], number>> = {}
  for (const key of RATE_KEYS) {
    const value = input[key]
    if (value === undefined) continue
    if (!Number.isFinite(value) || value < 0) {
      throw new TypeError(`${key} must be a finite nonnegative number`)
    }
    rates[key] = value
  }
  if (Object.keys(rates).length === 0) {
    throw new TypeError('at least one pricing rate is required')
  }
  return Object.freeze({ providerPattern, modelPattern, ...rates })
}

/** Select the most-specific matching rule. */
export function selectPricingRule(
  rules: readonly PricingRule[],
  provider: string | null,
  model: string | null,
): PricingRule | undefined {
  let selected: PricingRule | undefined
  let selectedScore = -1
  for (const rule of rules) {
    if (!matches(rule.providerPattern, provider) || !matches(rule.modelPattern, model)) continue
    const score = (rule.providerPattern === '*' ? 0 : 2) + (rule.modelPattern === '*' ? 0 : 1)
    if (score > selectedScore || (score === selectedScore && rule.updatedAt > (selected?.updatedAt ?? -1))) {
      selected = rule
      selectedScore = score
    }
  }
  return selected
}

/** Apply known bucket rates without ever converting an unknown rate to zero. */
export function priceUsage(usage: UsageBuckets, rule: PricingRates | undefined): PriceResult {
  const buckets = [
    [usage.inputTokens, rule?.inputUsdPerMillion],
    [usage.outputTokens, rule?.outputUsdPerMillion],
    [usage.cacheReadTokens, rule?.cacheReadUsdPerMillion],
    [usage.cacheWriteTokens, rule?.cacheWriteUsdPerMillion],
  ] as const
  let knownCostUsd = 0
  let pricedTokens = 0
  let unpricedTokens = 0
  for (const [tokens, rate] of buckets) {
    assertTokenCount(tokens)
    if (tokens === 0) continue
    if (rate === undefined) {
      unpricedTokens += tokens
    } else {
      if (!Number.isFinite(rate) || rate < 0) throw new TypeError('pricing rates must be finite and nonnegative')
      pricedTokens += tokens
      knownCostUsd += tokens * rate / 1_000_000
    }
  }
  const total = pricedTokens + unpricedTokens
  return Object.freeze({
    knownCostUsd,
    pricedTokens,
    unpricedTokens,
    coverage: total === 0 ? null : pricedTokens / total,
  })
}

function normalizePattern(value: string, field: string): string {
  const normalized = value.trim()
  if (normalized.length === 0) throw new TypeError(`${field} must not be blank`)
  if (normalized !== '*' && normalized.includes('*')) {
    throw new TypeError(`${field} supports only an exact value or "*"`)
  }
  return normalized
}

function matches(pattern: string, value: string | null): boolean {
  return pattern === '*' || value !== null && pattern === value
}

function assertTokenCount(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError('token counts must be nonnegative safe integers')
  }
}
