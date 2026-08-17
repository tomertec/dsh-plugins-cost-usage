import { Context, Service } from '@deepseek-ai/cordis'
import type { Session, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CostUsageDatabase, CostUsageService } from '../src/index.ts'

const services: CostUsageService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) await service.close()
})

const header = (id: string): SessionHeader => ({
  version: 0,
  id: SessionId(id),
  createdAt: 100,
  cwd: 'C:\\workspace',
})
const event = (value: object): SessionEvent => value as SessionEvent
const context = (seq: number): SessionEvent => event({
  type: 'request/context', seq, time: seq + 1,
  data: { provider: 'deepseek', model: 'deepseek-chat' },
})
const message = (seq: number, turn = 0): SessionEvent => event({
  type: 'assistant/message', seq, time: seq + 1,
  data: {
    turn,
    step: 0,
    message: { role: 'assistant', content: [] },
    usage: { inputTokens: 100, outputTokens: 20 },
  },
  surfaceOp: 'append',
})

function fakeSession(id: string, events: readonly SessionEvent[]): Session {
  return { id: SessionId(id), header: header(id), events } as Session
}

interface FakeQuery {
  listSessions: ReturnType<typeof vi.fn>
  readSession: ReturnType<typeof vi.fn>
  readTitle: ReturnType<typeof vi.fn>
}

async function mounted(query: FakeQuery): Promise<CostUsageService> {
  const ctx = new Context()
  ctx.provide('sessionQuery', query as never)
  const service = new CostUsageService(ctx, {
    databasePath: ':memory:',
    autoBackfill: false,
    backfillConcurrency: 2,
  })
  await (service as unknown as { [Service.init](): Promise<void> })[Service.init]()
  services.push(service)
  return service
}

function queryFor(logs: ReadonlyMap<string, readonly SessionEvent[]>): FakeQuery {
  return {
    listSessions: vi.fn(async () => [...logs.keys()].map(id => ({
      header: header(id), live: false, persisted: true,
    }))),
    readSession: vi.fn(async (id: string) => ({ session: header(id), events: logs.get(id) ?? [] })),
    readTitle: vi.fn(async () => undefined),
  }
}

describe('CostUsageService backfill', () => {
  it('imports every session and remains idempotent on rerun', async () => {
    const query = queryFor(new Map([
      ['one', [context(0), message(1)]],
      ['two', [context(0), message(1)]],
    ]))
    const service = await mounted(query)
    const first = await service.runBackfill()
    const second = await service.runBackfill()
    expect(first).toMatchObject({ sessionsTotal: 2, sessionsScanned: 2, eventsImported: 2, errors: 0 })
    expect(second).toMatchObject({ sessionsTotal: 2, sessionsScanned: 2, eventsImported: 0, errors: 0 })
    expect(query.readSession).toHaveBeenCalledTimes(4)
  })

  it('shares one in-flight manual backfill', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const query = queryFor(new Map([['one', [context(0), message(1)]]]))
    query.listSessions.mockImplementationOnce(async () => {
      await gate
      return [{ header: header('one'), live: false, persisted: true }]
    })
    const service = await mounted(query)
    const first = service.runBackfill()
    const second = service.runBackfill()
    expect(second).toBe(first)
    release()
    await expect(first).resolves.toMatchObject({ eventsImported: 1 })
  })

  it('contains one unreadable session and continues with the rest', async () => {
    const query = queryFor(new Map([
      ['broken', [context(0)]],
      ['good', [context(0), message(1)]],
    ]))
    query.readSession.mockImplementation(async (id: string) => {
      if (id === 'broken') throw new Error('bad persisted log')
      return { session: header(id), events: [context(0), message(1)] }
    })
    const service = await mounted(query)
    await expect(service.runBackfill()).resolves.toMatchObject({
      sessionsScanned: 2, eventsImported: 1, errors: 1,
    })
  })

  it('uses the latest persisted title while importing metadata', async () => {
    const query = queryFor(new Map([['one', [context(0), message(1)]]]))
    query.readTitle.mockResolvedValue({ title: 'Named session' })
    const service = await mounted(query)
    await expect(service.runBackfill()).resolves.toMatchObject({ eventsImported: 1 })
  })
})

describe('CostUsageService live collection', () => {
  it('seeds route context from existing events when mounted mid-session', async () => {
    const service = await mounted(queryFor(new Map()))
    const events = [context(0), message(1)]
    service.collectEvent(fakeSession('live', events), events[1]!)
    await service.close()
    services.length = 0
  })

  it('validates configuration boundaries', () => {
    expect(() => new CostUsageService(new Context(), { backfillConcurrency: 0 })).toThrow(/1 through 16/)
    expect(() => new CostUsageService(new Context(), { backfillConcurrency: 17 })).toThrow(/1 through 16/)
  })

  it('persists live usage into the configured file', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const root = await mkdtemp(join(tmpdir(), 'dsh-cost-service-'))
    const path = join(root, 'ledger.sqlite')
    try {
      const ctx = new Context()
      ctx.provide('sessionQuery', queryFor(new Map()) as never)
      const service = new CostUsageService(ctx, { databasePath: path, autoBackfill: false })
      await (service as unknown as { [Service.init](): Promise<void> })[Service.init]()
      const events = [context(0), message(1)]
      service.collectEvent(fakeSession('live', events), events[1]!)
      await service.close()
      const db = await CostUsageDatabase.open(path)
      expect(db.countUsage()).toBe(1)
      db.close()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
