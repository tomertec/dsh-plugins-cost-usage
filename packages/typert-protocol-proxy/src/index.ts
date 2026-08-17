/** Build-time source facade letting Typert analyze an external plugin workspace. */
import { Service, type Context } from '@deepseek-ai/cordis'
export * from '@dsh-plugins/official-typert-protocol'

const SEGMENT = /^[A-Za-z0-9_$.-]+$/
declare const LOOKUP_HOST: unique symbol
declare const LOOKUP_WIRE: unique symbol
declare const CONTEXT_WIRE: unique symbol

export interface TypertLookup<Host, Wire> {
  readonly [LOOKUP_HOST]: Host
  readonly [LOOKUP_WIRE]: Wire
}
export interface TypertContext<Wire> {
  readonly [CONTEXT_WIRE]: Wire
}
export interface TypertLookupMap {}
export interface TypertContextMap {}
export interface TypertRemoteMap {}

type MethodDecorator = <This extends object, Args extends unknown[], Result>(
  method: (this: This, ...args: Args) => Result,
  context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Result>,
) => void

export interface TypertGatewayBinding<S extends object = object> {
  readonly service: S
  readonly serviceKey: string
  readonly namespace: string
}

export function bindTypertRemote<S extends object>(service: S, serviceKey: string): TypertGatewayBinding<S> {
  validate(serviceKey)
  return Object.freeze({ service, serviceKey, namespace: serviceKey })
}

export abstract class TypertRemoteService<T = never> extends Service<T> {
  readonly typertRemote: TypertGatewayBinding<this>
  protected constructor(ctx: Context, serviceKey: string) {
    super(ctx, serviceKey)
    this.typertRemote = bindTypertRemote(this, this.name)
  }
}

export function Remote(exportName: string): MethodDecorator {
  validate(exportName)
  return (_method, context) => {
    if (context.private || context.static || typeof context.name !== 'string') {
      throw new TypeError('Remote decorators require public instance methods')
    }
  }
}

function validate(value: string): void {
  if (value === '.' || value === '..' || !SEGMENT.test(value)) {
    throw new TypeError('invalid Typert Remote segment')
  }
}
