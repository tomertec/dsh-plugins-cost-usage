import { useState } from 'react'
import type { FormEvent } from 'react'
import type { CsvExport, PricingRuleInput } from '@dsh-plugins/cost-usage/types'
import type { CostUsageController, CostUsageView } from './controller.ts'
import type { CostUsageLocaleKey } from './locales.ts'
import styles from './CostUsageSection.module.css'

export interface OperationsPanelProps {
  readonly controller: CostUsageController
  readonly view: CostUsageView
  readonly t: (key: CostUsageLocaleKey) => string
}

/** Pricing CRUD, historical import, and filtered CSV export controls. */
export function OperationsPanel({ controller, view, t }: OperationsPanelProps) {
  const [providerPattern, setProviderPattern] = useState('*')
  const [modelPattern, setModelPattern] = useState('*')
  const [inputRate, setInputRate] = useState('')
  const [outputRate, setOutputRate] = useState('')
  const [cacheReadRate, setCacheReadRate] = useState('')
  const [cacheWriteRate, setCacheWriteRate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    try {
      const request = pricingInput({
        providerPattern,
        modelPattern,
        inputRate,
        outputRate,
        cacheReadRate,
        cacheWriteRate,
      })
      setBusy(true)
      setError(null)
      const result = await controller.putPricing(request)
      if (!result.ok) setError(result.error.message)
      else {
        setInputRate('')
        setOutputRate('')
        setCacheReadRate('')
        setCacheWriteRate('')
      }
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: number) => {
    setBusy(true)
    setError(null)
    const result = await controller.deletePricing(id)
    if (!result.ok) setError(result.error.message)
    setBusy(false)
  }

  const backfill = async () => {
    setBusy(true)
    setError(null)
    const result = await controller.startBackfill()
    if (!result.ok) setError(result.error.message)
    setBusy(false)
  }

  const exportCsv = async () => {
    setBusy(true)
    setError(null)
    try {
      downloadCsv(await controller.exportCsv())
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  return <article className={styles.operations}>
    <div className={styles.panelHeader}>
      <div><h3>{t('operations')}</h3></div>
      <button className={styles.secondaryButton} type="button" disabled={busy} onClick={() => { void exportCsv() }}>
        {t('exportCsv')}
      </button>
    </div>
    {error !== null && <div className={styles.inlineError} role="alert">{error}</div>}

    <section className={styles.operationSection} aria-labelledby="cost-usage-backfill">
      <div>
        <h4 id="cost-usage-backfill">{t('backfillTitle')}</h4>
        <p>{t('backfillDescription')}</p>
      </div>
      <div className={styles.backfillStats}>
        <Stat label={t('scanned')} value={`${view.backfill?.sessionsScanned ?? 0} / ${view.backfill?.sessionsTotal ?? 0}`} />
        <Stat label={t('imported')} value={String(view.backfill?.eventsImported ?? 0)} />
        <Stat label={t('errors')} value={String(view.backfill?.errors ?? 0)} />
      </div>
      <button className={styles.secondaryButton} type="button" disabled={busy || view.backfill?.running === true} onClick={() => { void backfill() }}>
        {view.backfill?.running === true ? t('running') : t('runBackfill')}
      </button>
    </section>

    <section className={styles.operationSection} aria-labelledby="cost-usage-pricing">
      <div>
        <h4 id="cost-usage-pricing">{t('pricingTitle')}</h4>
        <p>{t('pricingDescription')}</p>
      </div>
      <form className={styles.pricingForm} onSubmit={event => { void save(event) }}>
        <RateField label={t('providerPattern')} value={providerPattern} onChange={setProviderPattern} />
        <RateField label={t('modelPattern')} value={modelPattern} onChange={setModelPattern} />
        <RateField label={t('inputRate')} value={inputRate} onChange={setInputRate} numeric />
        <RateField label={t('outputRate')} value={outputRate} onChange={setOutputRate} numeric />
        <RateField label={t('cacheReadRate')} value={cacheReadRate} onChange={setCacheReadRate} numeric />
        <RateField label={t('cacheWriteRate')} value={cacheWriteRate} onChange={setCacheWriteRate} numeric />
        <button className={styles.primaryButton} type="submit" disabled={busy}>{t('saveRule')}</button>
      </form>

      {view.pricing.length === 0
        ? <p className={styles.muted}>{t('noRules')}</p>
        : <div className={styles.ruleList}>{view.pricing.map(rule => (
            <div className={styles.rule} key={rule.id}>
              <div>
                <strong>{rule.providerPattern} / {rule.modelPattern}</strong>
                <small>{ruleRates(rule)}</small>
              </div>
              <button type="button" disabled={busy} onClick={() => { void remove(rule.id) }}>{t('deleteRule')}</button>
            </div>
          ))}</div>}
    </section>
  </article>
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div><span>{label}</span><strong>{value}</strong></div>
}

function RateField({
  label,
  value,
  onChange,
  numeric = false,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  numeric?: boolean
}) {
  return <label className={styles.field}>
    <span>{label}</span>
    <input
      value={value}
      type={numeric ? 'number' : 'text'}
      {...numeric ? { min: 0, step: 'any', inputMode: 'decimal' as const } : {}}
      onChange={event => { onChange(event.target.value) }}
    />
  </label>
}

interface Draft {
  providerPattern: string
  modelPattern: string
  inputRate: string
  outputRate: string
  cacheReadRate: string
  cacheWriteRate: string
}

export function pricingInput(draft: Draft): PricingRuleInput {
  const providerPattern = draft.providerPattern.trim()
  const modelPattern = draft.modelPattern.trim()
  if (providerPattern.length === 0 || modelPattern.length === 0) throw new TypeError('provider and model patterns are required')
  const inputUsdPerMillion = optionalRate(draft.inputRate)
  const outputUsdPerMillion = optionalRate(draft.outputRate)
  const cacheReadUsdPerMillion = optionalRate(draft.cacheReadRate)
  const cacheWriteUsdPerMillion = optionalRate(draft.cacheWriteRate)
  if ([inputUsdPerMillion, outputUsdPerMillion, cacheReadUsdPerMillion, cacheWriteUsdPerMillion]
    .every(value => value === null)) throw new TypeError('at least one rate is required')
  return {
    providerPattern,
    modelPattern,
    ...(inputUsdPerMillion === null ? {} : { inputUsdPerMillion }),
    ...(outputUsdPerMillion === null ? {} : { outputUsdPerMillion }),
    ...(cacheReadUsdPerMillion === null ? {} : { cacheReadUsdPerMillion }),
    ...(cacheWriteUsdPerMillion === null ? {} : { cacheWriteUsdPerMillion }),
  }
}

function optionalRate(value: string): number | null {
  if (value.trim() === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) throw new TypeError('rates must be finite nonnegative numbers')
  return parsed
}

function ruleRates(rule: CostUsageView['pricing'][number]): string {
  const values = [
    ['in', rule.inputUsdPerMillion],
    ['out', rule.outputUsdPerMillion],
    ['cache read', rule.cacheReadUsdPerMillion],
    ['cache write', rule.cacheWriteUsdPerMillion],
  ].filter((item): item is [string, number] => item[1] !== null)
  return values.map(([name, rate]) => `${name} $${String(rate)}/M`).join(' · ')
}

export function downloadCsv(file: CsvExport): void {
  const blob = new Blob([file.content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file.filename
  anchor.style.display = 'none'
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    URL.revokeObjectURL(url)
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'operation failed'
}
