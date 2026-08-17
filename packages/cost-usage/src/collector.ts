import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { CollectorDiagnostic, UsageBuckets, UsageEventInput } from './types.ts'

export interface RouteIdentity {
  readonly provider: string
  readonly model: string
}

export interface LiveFoldState {
  readonly route: RouteIdentity | null
}

export interface LiveFoldResult {
  readonly state: LiveFoldState
  readonly usage: UsageEventInput | null
  readonly diagnostic: CollectorDiagnostic | null
}

export interface FoldResult {
  readonly usage: readonly UsageEventInput[]
  readonly capturedThroughSeq: number
  readonly latestRoute: RouteIdentity | null
  readonly diagnostics: readonly CollectorDiagnostic[]
}

/** Fold one complete raw log while emitting only samples beyond its contiguous checkpoint. */
export function foldSessionEvents(
  sessionId: string,
  events: readonly SessionEvent[],
  capturedThroughSeq: number,
): FoldResult {
  let state: LiveFoldState = Object.freeze({ route: null })
  const usage: UsageEventInput[] = []
  const diagnostics: CollectorDiagnostic[] = []
  let captured = -1
  for (const event of events) {
    captured = Math.max(captured, event.seq)
    const next = foldLiveEvent(sessionId, state, event)
    state = next.state
    if (event.seq > capturedThroughSeq && next.usage !== null) usage.push(next.usage)
    if (event.seq > capturedThroughSeq && next.diagnostic !== null) diagnostics.push(next.diagnostic)
  }
  return Object.freeze({
    usage: Object.freeze(usage),
    capturedThroughSeq: captured,
    latestRoute: state.route,
    diagnostics: Object.freeze(diagnostics),
  })
}

/** Seed route state from a prefix without retaining any Session-owned objects. */
export function foldRouteState(events: readonly SessionEvent[], beforeSeq = Number.POSITIVE_INFINITY): LiveFoldState {
  let state: LiveFoldState = Object.freeze({ route: null })
  for (const event of events) {
    if (event.seq >= beforeSeq) break
    state = foldLiveEvent('', state, event).state
  }
  return state
}

/** Fold one committed event for the live collector. */
export function foldLiveEvent(
  sessionId: string,
  previous: LiveFoldState,
  event: SessionEvent,
): LiveFoldResult {
  const route = routeFromEvent(event)
  const state = route === undefined ? previous : Object.freeze({ route })
  const sample = usageFromEvent(event)
  if (sample === undefined) return Object.freeze({ state, usage: null, diagnostic: null })
  const buckets = normalizeUsage(sample.usage)
  if (buckets === null) {
    return Object.freeze({
      state,
      usage: null,
      diagnostic: Object.freeze({
        sessionId,
        eventSeq: event.seq,
        code: 'invalid-usage',
        message: 'provider usage contains an invalid token count',
      }),
    })
  }
  return Object.freeze({
    state,
    usage: Object.freeze({
      sessionId,
      eventSeq: event.seq,
      turn: sample.turn,
      step: sample.step,
      sampleKind: sample.kind,
      eventTime: event.time,
      provider: state.route?.provider ?? null,
      model: state.route?.model ?? null,
      ...buckets,
    }),
    diagnostic: null,
  })
}

function routeFromEvent(event: SessionEvent): RouteIdentity | null | undefined {
  if (event.type === 'request/context') {
    return route(event.data.provider, event.data.model)
  }
  if (event.type === 'request/header') {
    const config = event.data.header.config as { provider?: unknown; model?: unknown }
    if (typeof config.provider === 'string' && typeof config.model === 'string') {
      return route(config.provider, config.model)
    }
  }
  return undefined
}

function route(provider: string, model: string): RouteIdentity | null {
  return provider.length > 0 && model.length > 0 ? Object.freeze({ provider, model }) : null
}

interface UsageSample {
  readonly turn: number
  readonly step: number
  readonly kind: 'chunk' | 'message'
  readonly usage: unknown
}

function usageFromEvent(event: SessionEvent): UsageSample | undefined {
  if (event.type === 'assistant/chunk' && event.data.chunk.type === 'usage') {
    return { turn: event.data.turn, step: event.data.step, kind: 'chunk', usage: event.data.chunk.usage }
  }
  if (event.type === 'assistant/message' && event.data.usage !== undefined) {
    return { turn: event.data.turn, step: event.data.step, kind: 'message', usage: event.data.usage }
  }
  return undefined
}

function normalizeUsage(value: unknown): UsageBuckets | null {
  if (typeof value !== 'object' || value === null) return null
  const usage = value as Record<string, unknown>
  const inputTokens = token(usage.inputTokens)
  const outputTokens = token(usage.outputTokens)
  const cacheReadTokens = usage.cacheReadTokens === undefined ? 0 : token(usage.cacheReadTokens)
  const cacheWriteTokens = usage.cacheWriteTokens === undefined ? 0 : token(usage.cacheWriteTokens)
  if (inputTokens === null || outputTokens === null
      || cacheReadTokens === null || cacheWriteTokens === null) return null
  return Object.freeze({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens })
}

function token(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}
