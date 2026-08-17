import { useEffect, useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-web-react'
import type { CostUsageController, CostUsageView } from './controller.ts'
import type { CostUsageLocaleKey } from './locales.ts'
import { OperationsPanel } from './OperationsPanel.tsx'
import styles from './CostUsageSection.module.css'

export interface CostUsageSectionInjected {
  readonly controller: CostUsageController
  readonly useSnapshot: SnapshotSelectorHook<CostUsageView>
  readonly t: (key: CostUsageLocaleKey) => string
}

export type CostUsageSectionProps = Partial<CostUsageSectionInjected>

/** Responsive settings dashboard for token usage and estimated known cost. */
export function CostUsageSection(props: CostUsageSectionProps) {
  const { controller, useSnapshot, t } = props
  if (controller === undefined || useSnapshot === undefined || t === undefined) return null
  const view = useSnapshot(state => state)
  const [rangeDays, setRangeDays] = useState('30')
  const [provider, setProvider] = useState(view.filter.provider ?? '')
  const [model, setModel] = useState(view.filter.model ?? '')

  useEffect(() => {
    void controller.refresh()
  }, [controller])

  const apply = (event: FormEvent) => {
    event.preventDefault()
    const endTime = Date.now()
    const startTime = Math.max(0, endTime - Number(rangeDays) * 86_400_000)
    void controller.setFilter({
      startTime,
      endTime,
      ...(provider.trim() === '' ? {} : { provider: provider.trim() }),
      ...(model.trim() === '' ? {} : { model: model.trim() }),
    })
  }

  const dashboard = view.dashboard
  const total = dashboard?.totals
  return (
    <section className={styles.root} aria-labelledby="cost-usage-title">
      <header className={styles.header}>
        <div>
          <h2 id="cost-usage-title" className={styles.title}>{t('title')}</h2>
          <p className={styles.subtitle}>{t('subtitle')}</p>
        </div>
        <button className={styles.secondaryButton} type="button" onClick={() => { void controller.refresh() }}>
          {view.refreshing ? t('refreshing') : t('refresh')}
        </button>
      </header>

      <form className={styles.filters} onSubmit={apply} aria-label={t('apply')}>
        <label className={styles.field}>
          <span>{t('range')}</span>
          <select value={rangeDays} onChange={event => { setRangeDays(event.target.value) }}>
            <option value="7">{t('last7')}</option>
            <option value="30">{t('last30')}</option>
            <option value="90">{t('last90')}</option>
          </select>
        </label>
        <label className={styles.field}>
          <span>{t('provider')}</span>
          <input value={provider} onChange={event => { setProvider(event.target.value) }} placeholder={t('provider')} />
        </label>
        <label className={styles.field}>
          <span>{t('model')}</span>
          <input value={model} onChange={event => { setModel(event.target.value) }} placeholder={t('model')} />
        </label>
        <button className={styles.primaryButton} type="submit">{t('apply')}</button>
      </form>

      {view.error !== null && <div className={styles.error} role="alert">{view.error}</div>}
      {view.status === 'loading' && dashboard === null
        ? <div className={styles.loading} role="status">{t('loading')}</div>
        : <>
            <div className={styles.metrics}>
              <Metric label={t('totalTokens')} value={formatInteger(total?.totalTokens ?? 0)} />
              <Metric
                label={t('inputOutput')}
                value={`${formatInteger(total?.inputTokens ?? 0)} / ${formatInteger(total?.outputTokens ?? 0)}`}
              />
              <Metric
                label={t('estimatedCost')}
                value={total === undefined || total.pricedTokens === 0 ? t('unavailable') : formatUsd(total.knownCostUsd)}
                {...total === undefined || total.coverage === null ? {} : { detail: formatPercent(total.coverage) }}
              />
              <Metric
                label={t('pricingCoverage')}
                value={total?.coverage === null || total?.coverage === undefined ? t('unavailable') : formatPercent(total.coverage)}
                {...total === undefined ? {} : { detail: `${formatInteger(total.unpricedTokens)} unpriced` }}
              />
            </div>

            {total?.totalTokens === 0 || dashboard === null
              ? <div className={styles.empty}>{t('noUsage')}</div>
              : <>
                  <div className={styles.grid}>
                    <article className={styles.panel}>
                      <h3>{t('trend')}</h3>
                      <DailyChart rows={dashboard.daily} />
                    </article>
                    <article className={styles.panel}>
                      <h3>{t('models')}</h3>
                      <div className={styles.tableWrap}>
                        <table>
                          <thead><tr><th>{t('model')}</th><th>{t('tokens')}</th><th>{t('cost')}</th></tr></thead>
                          <tbody>{dashboard.models.map(row => (
                            <tr key={`${row.provider ?? ''}/${row.model ?? ''}`}>
                              <td><strong>{row.model ?? t('unknown')}</strong><small>{row.provider ?? t('unknown')}</small></td>
                              <td>{formatInteger(row.totalTokens)}</td>
                              <td>{row.pricedTokens === 0 ? '—' : formatUsd(row.knownCostUsd)}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      </div>
                    </article>
                  </div>
                  <SessionTable controller={controller} view={view} t={t} />
                </>}
          </>}
      <OperationsPanel controller={controller} view={view} t={t} />
    </section>
  )
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <article className={styles.metric}><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</article>
}

function DailyChart({ rows }: { rows: NonNullable<CostUsageView['dashboard']>['daily'] }) {
  const max = Math.max(1, ...rows.map(row => row.totalTokens))
  return <div className={styles.chart} aria-label="Daily token chart">
    {rows.map(row => (
      <div className={styles.barColumn} key={row.date} title={`${row.date}: ${formatInteger(row.totalTokens)}`}>
        <div className={styles.barTrack}>
          <div className={styles.bar} style={{ '--height': `${Math.max(2, row.totalTokens / max * 100)}%` } as CSSProperties} />
        </div>
        <span>{row.date.slice(5)}</span>
      </div>
    ))}
  </div>
}

function SessionTable({
  controller,
  view,
  t,
}: {
  controller: CostUsageController
  view: CostUsageView
  t: (key: CostUsageLocaleKey) => string
}) {
  const page = view.sessions
  if (page === null) return null
  const hasNext = (page.page + 1) * page.pageSize < page.totalRows
  return <article className={styles.panel}>
    <div className={styles.panelHeader}>
      <h3>{t('sessions')}</h3>
      <span>{page.totalRows}</span>
    </div>
    <div className={styles.tableWrap}>
      <table>
        <thead><tr><th>{t('session')}</th><th>{t('lastUsed')}</th><th>{t('tokens')}</th><th>{t('coverage')}</th></tr></thead>
        <tbody>{page.rows.map(row => (
          <tr key={row.sessionId}>
            <td><strong>{row.title ?? row.sessionId}</strong><small>{row.title === null ? '' : row.sessionId}</small></td>
            <td>{new Date(row.lastUsedAt).toLocaleString()}</td>
            <td>{formatInteger(row.totalTokens)}</td>
            <td>{row.coverage === null ? '—' : formatPercent(row.coverage)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
    <div className={styles.pagination}>
      <button type="button" disabled={page.page === 0} onClick={() => { void controller.setPage(page.page - 1) }}>{t('previous')}</button>
      <span>{page.page + 1}</span>
      <button type="button" disabled={!hasNext} onClick={() => { void controller.setPage(page.page + 1) }}>{t('next')}</button>
    </div>
  </article>
}

function formatInteger(value: number): string {
  return new Intl.NumberFormat().format(value)
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(value)
}

function formatPercent(value: number): string {
  return new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value)
}
