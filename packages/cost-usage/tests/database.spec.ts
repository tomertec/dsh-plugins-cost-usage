import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { CostUsageDatabase } from '../src/database.ts'
import type { SessionMetadataInput, UsageEventInput } from '../src/types.ts'

const databases: CostUsageDatabase[] = []
const temporary: string[] = []
afterEach(async () => {
  for (const db of databases.splice(0)) db.close()
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true })
})

const session: SessionMetadataInput = {
  sessionId: 'session-1',
  createdAt: 100,
  title: 'Cost test',
  cwd: 'C:\\workspace',
  parentSession: null,
  delegationDepth: null,
}

function usage(overrides: Partial<UsageEventInput> = {}): UsageEventInput {
  return {
    sessionId: 'session-1',
    eventSeq: 12,
    turn: 1,
    step: 0,
    sampleKind: 'message',
    eventTime: 1_000,
    provider: 'deepseek',
    model: 'deepseek-chat',
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 3,
    cacheWriteTokens: 4,
    ...overrides,
  }
}

async function memory(): Promise<CostUsageDatabase> {
  const db = await CostUsageDatabase.open(':memory:')
  databases.push(db)
  return db
}

describe('CostUsageDatabase', () => {
  it('creates schema and protects duplicate session/event rows', async () => {
    const db = await memory()
    db.upsertSession(session)
    expect(db.insertUsage(usage())).toBe(true)
    expect(db.insertUsage(usage())).toBe(false)
    expect(db.countUsage()).toBe(1)
  })

  it('imports a contiguous session atomically and advances progress', async () => {
    const db = await memory()
    expect(db.importSession(session, [usage()], 12)).toBe(1)
    expect(db.capturedThrough('session-1')).toBe(12)
    expect(db.importSession(session, [usage()], 12)).toBe(0)
    expect(db.countUsage()).toBe(1)
  })

  it('validates a whole import before changing metadata or usage', async () => {
    const db = await memory()
    const invalid = usage({ outputTokens: -1 })
    expect(() => db.importSession(session, [invalid], 12)).toThrow(/outputTokens/)
    expect(db.countUsage()).toBe(0)
    expect(db.capturedThrough(session.sessionId)).toBe(-1)
  })

  it('never moves a capture checkpoint backwards', async () => {
    const db = await memory()
    db.upsertSession(session)
    db.markCapturedThrough(session.sessionId, 20)
    db.markCapturedThrough(session.sessionId, 10)
    expect(db.capturedThrough(session.sessionId)).toBe(20)
  })

  it('creates, replaces, lists, and deletes pricing rules', async () => {
    const db = await memory()
    const created = db.putPricingRule({
      providerPattern: 'deepseek',
      modelPattern: '*',
      inputUsdPerMillion: 1,
    }, 100)
    const replaced = db.putPricingRule({
      providerPattern: 'deepseek',
      modelPattern: '*',
      outputUsdPerMillion: 2,
    }, 200)
    expect(replaced.id).toBe(created.id)
    expect(db.listPricingRules()).toEqual([{ 
      id: created.id,
      providerPattern: 'deepseek',
      modelPattern: '*',
      outputUsdPerMillion: 2,
      updatedAt: 200,
    }])
    expect(db.deletePricingRule(created.id)).toBe(true)
    expect(db.deletePricingRule(created.id)).toBe(false)
  })

  it('stores and retrieves detached backfill status', async () => {
    const db = await memory()
    db.setBackfillStatus({
      lastStartedAt: 10,
      lastFinishedAt: 20,
      sessionsTotal: 3,
      sessionsScanned: 2,
      eventsImported: 8,
      errors: 1,
    })
    expect(db.getBackfillStatus(true)).toEqual({
      running: true,
      lastStartedAt: 10,
      lastFinishedAt: 20,
      sessionsTotal: 3,
      sessionsScanned: 2,
      eventsImported: 8,
      errors: 1,
    })
  })

  it('reopens a file database without losing rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-cost-usage-'))
    temporary.push(root)
    const path = join(root, 'nested', 'ledger.sqlite')
    const first = await CostUsageDatabase.open(path)
    first.importSession(session, [usage()], 12)
    first.close()
    const second = await CostUsageDatabase.open(path)
    databases.push(second)
    expect(second.countUsage()).toBe(1)
    expect(second.capturedThrough(session.sessionId)).toBe(12)
  })
})
