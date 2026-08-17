import { describe, expect, it } from 'vitest'
import { normalizePricingRule, priceUsage, selectPricingRule } from '../src/pricing.ts'
import type { PricingRule, UsageBuckets } from '../src/types.ts'

function rule(
  providerPattern: string,
  modelPattern: string,
  inputUsdPerMillion: number | undefined = 1,
  outputUsdPerMillion: number | null = 1,
  updatedAt = 1,
): PricingRule {
  return {
    id: updatedAt,
    providerPattern,
    modelPattern,
    ...(inputUsdPerMillion === undefined ? {} : { inputUsdPerMillion }),
    ...(outputUsdPerMillion === null ? {} : { outputUsdPerMillion }),
    updatedAt,
  }
}

const emptyUsage: UsageBuckets = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
}

describe('selectPricingRule', () => {
  it('prefers exact provider and model over wildcard rules', () => {
    const selected = selectPricingRule([
      rule('*', '*', 1),
      rule('deepseek', '*', 2),
      rule('*', 'deepseek-chat', 2.5),
      rule('deepseek', 'deepseek-chat', 3),
    ], 'deepseek', 'deepseek-chat')
    expect(selected?.inputUsdPerMillion).toBe(3)
  })

  it('prefers exact provider wildcard over wildcard provider exact model', () => {
    const selected = selectPricingRule([
      rule('*', 'shared-name', 1),
      rule('gateway', '*', 2),
    ], 'gateway', 'shared-name')
    expect(selected?.inputUsdPerMillion).toBe(2)
  })

  it('uses the newest rule to break equal-specificity ties', () => {
    const selected = selectPricingRule([
      rule('deepseek', '*', 1, 1, 1),
      rule('deepseek', '*', 2, 2, 2),
    ], 'deepseek', 'anything')
    expect(selected?.updatedAt).toBe(2)
  })

  it('lets the universal rule cover unknown route metadata', () => {
    expect(selectPricingRule([rule('*', '*')], null, null)?.providerPattern).toBe('*')
    expect(selectPricingRule([rule('deepseek', '*')], null, null)).toBeUndefined()
  })
})

describe('priceUsage', () => {
  it('does not treat an unknown output rate as zero cost', () => {
    const priced = priceUsage({
      inputTokens: 1_000_000,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }, rule('deepseek', 'deepseek-chat', 1, null))
    expect(priced.knownCostUsd).toBe(1)
    expect(priced.pricedTokens).toBe(1_000_000)
    expect(priced.unpricedTokens).toBe(10)
    expect(priced.coverage).toBeCloseTo(1_000_000 / 1_000_010)
  })

  it('prices each token bucket independently', () => {
    const priced = priceUsage({
      inputTokens: 1_000_000,
      outputTokens: 2_000_000,
      cacheReadTokens: 3_000_000,
      cacheWriteTokens: 4_000_000,
    }, {
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 2,
      cacheReadUsdPerMillion: 0.5,
      cacheWriteUsdPerMillion: 4,
    })
    expect(priced.knownCostUsd).toBe(22.5)
    expect(priced.coverage).toBe(1)
  })

  it('reports null coverage when there is no usage', () => {
    expect(priceUsage(emptyUsage, undefined)).toEqual({
      knownCostUsd: 0,
      pricedTokens: 0,
      unpricedTokens: 0,
      coverage: null,
    })
  })

  it('rejects invalid token counts and rates', () => {
    expect(() => priceUsage({ ...emptyUsage, inputTokens: -1 }, {})).toThrow(/token counts/)
    expect(() => priceUsage({ ...emptyUsage, inputTokens: 1 }, { inputUsdPerMillion: Number.NaN })).toThrow(/rates/)
  })
})

describe('normalizePricingRule', () => {
  it('trims exact patterns and preserves absent rates', () => {
    expect(normalizePricingRule({
      providerPattern: ' deepseek ',
      modelPattern: '*',
      inputUsdPerMillion: 0,
    })).toEqual({ providerPattern: 'deepseek', modelPattern: '*', inputUsdPerMillion: 0 })
  })

  it('rejects partial wildcards, blank patterns, absent rates, and negative rates', () => {
    expect(() => normalizePricingRule({
      providerPattern: 'deep*', modelPattern: '*', inputUsdPerMillion: 1,
    })).toThrow(/exact value/)
    expect(() => normalizePricingRule({
      providerPattern: ' ', modelPattern: '*', inputUsdPerMillion: 1,
    })).toThrow(/blank/)
    expect(() => normalizePricingRule({ providerPattern: '*', modelPattern: '*' })).toThrow(/at least one/)
    expect(() => normalizePricingRule({
      providerPattern: '*', modelPattern: '*', outputUsdPerMillion: -1,
    })).toThrow(/nonnegative/)
  })
})
