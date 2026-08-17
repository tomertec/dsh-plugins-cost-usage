import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-web-react'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { CostUsageController } from './controller.ts'
import type { CostUsageRemote } from './controller.ts'
import { CostUsageSection } from './CostUsageSection.tsx'
import type { CostUsageSectionInjected } from './CostUsageSection.tsx'
import { en, zh } from './locales.ts'
import type { CostUsageLocaleKey } from './locales.ts'

export type { CostUsageRemote, CostUsageView } from './controller.ts'
export type { CostUsageSectionInjected, CostUsageSectionProps } from './CostUsageSection.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'settings.costUsage': CostUsageLocaleKey
  }
}

export const NS = 'settings.costUsage'
export const inject = ['slots', 'locale', 'remote', 'remote.costUsage']

/** Register the Usage & Cost dashboard as an additive Settings section. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'ui-cost-usage: dictionaries')
  const remote = ctx.remote as typeof ctx.remote & { readonly costUsage: CostUsageRemote }
  const controller = new CostUsageController(remote.costUsage)
  ctx.effect(() => () => { controller.dispose() }, 'ui-cost-usage: controller')
  const useSnapshot = bindSnapshotSelector(controller)
  const t = ctx.locale.bind(NS)
  const injected = (): CostUsageSectionInjected => ({ controller, useSnapshot, t })
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'cost-usage',
    order: 12,
    label: () => t('nav'),
    locale: NS,
    inject: injected,
  }, CostUsageSection))
}
