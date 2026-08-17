import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { foldLiveEvent, foldRouteState, foldSessionEvents } from '../src/collector.ts'

function event(value: object): SessionEvent {
  return value as SessionEvent
}

const context = (seq: number, provider = 'deepseek', model = 'deepseek-chat'): SessionEvent => event({
  type: 'request/context', seq, time: seq * 10, data: { provider, model },
})
const message = (seq: number, turn: number, step: number, usage?: object): SessionEvent => event({
  type: 'assistant/message', seq, time: seq * 10,
  data: { turn, step, message: { role: 'assistant', content: [] }, ...(usage === undefined ? {} : { usage }) },
  surfaceOp: 'append',
})
const chunkUsage = (seq: number, turn: number, step: number, usage: object): SessionEvent => event({
  type: 'assistant/chunk', seq, time: seq * 10,
  data: { turn, step, chunk: { type: 'usage', usage } },
})
const usage = (inputTokens = 100, outputTokens = 20): object => ({ inputTokens, outputTokens })

describe('foldSessionEvents', () => {
  it('attributes a finalized response to the latest request context', () => {
    const result = foldSessionEvents('s1', [context(0), message(1, 0, 0, usage())], -1)
    expect(result.usage).toEqual([expect.objectContaining({
      sessionId: 's1', eventSeq: 1, provider: 'deepseek', model: 'deepseek-chat',
      inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0,
    })])
  })

  it('keeps provisional and final samples so reporting can select the latest step sample', () => {
    const result = foldSessionEvents('s1', [
      context(0),
      chunkUsage(1, 0, 0, usage(90, 10)),
      message(2, 0, 0, usage(100, 20)),
    ], -1)
    expect(result.usage.map(row => [row.sampleKind, row.eventSeq, row.inputTokens])).toEqual([
      ['chunk', 1, 90],
      ['message', 2, 100],
    ])
  })

  it('retains chunk-only usage from a failed or cancelled request', () => {
    const result = foldSessionEvents('s1', [context(0), chunkUsage(1, 2, 3, usage())], -1)
    expect(result.usage).toHaveLength(1)
    expect(result.usage[0]).toMatchObject({ sampleKind: 'chunk', turn: 2, step: 3 })
  })

  it('tracks route changes between responses', () => {
    const result = foldSessionEvents('s1', [
      context(0, 'deepseek', 'chat'),
      message(1, 0, 0, usage()),
      context(2, 'openai', 'gpt'),
      message(3, 1, 0, usage()),
    ], -1)
    expect(result.usage.map(row => `${row.provider}/${row.model}`)).toEqual(['deepseek/chat', 'openai/gpt'])
  })

  it('uses request header config as a route fallback', () => {
    const header = event({
      type: 'request/header', seq: 0, time: 0,
      data: { reason: 'initial', header: { config: { provider: 'gateway', model: 'model-a' } } },
    })
    expect(foldSessionEvents('s1', [header, message(1, 0, 0, usage())], -1).usage[0]).toMatchObject({
      provider: 'gateway', model: 'model-a',
    })
  })

  it('stores missing route as null instead of inventing attribution', () => {
    expect(foldSessionEvents('s1', [message(0, 0, 0, usage())], -1).usage[0]).toMatchObject({
      provider: null, model: null,
    })
  })

  it('skips assistant messages without usage', () => {
    expect(foldSessionEvents('s1', [message(0, 0, 0)], -1).usage).toEqual([])
  })

  it('skips invalid usage with a structured diagnostic', () => {
    const result = foldSessionEvents('s1', [message(0, 0, 0, usage(-1, 20))], -1)
    expect(result.usage).toEqual([])
    expect(result.diagnostics).toEqual([{
      sessionId: 's1', eventSeq: 0, code: 'invalid-usage',
      message: 'provider usage contains an invalid token count',
    }])
  })

  it('folds old route context while emitting only events beyond the checkpoint', () => {
    const result = foldSessionEvents('s1', [context(0), message(1, 0, 0, usage()), message(2, 1, 0, usage())], 1)
    expect(result.usage.map(row => row.eventSeq)).toEqual([2])
    expect(result.usage[0]).toMatchObject({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(result.capturedThroughSeq).toBe(2)
  })
})

describe('live folds', () => {
  it('seeds route state only from the prefix before the delivered event', () => {
    const events = [context(0, 'first', 'one'), context(2, 'later', 'two')]
    expect(foldRouteState(events, 2).route).toEqual({ provider: 'first', model: 'one' })
  })

  it('applies a committed event without retaining its source object', () => {
    const initial = foldRouteState([context(0)])
    const result = foldLiveEvent('s1', initial, message(1, 0, 0, usage()))
    expect(result.usage).toMatchObject({ eventSeq: 1, provider: 'deepseek' })
    expect(result.diagnostic).toBeNull()
  })
})
