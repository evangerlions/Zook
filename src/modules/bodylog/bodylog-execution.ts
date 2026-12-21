/** Stable execution boundary; each call owns its database transaction/context. */
export type BodyLogExecution = <T>(operation: () => Promise<T>) => Promise<T>;

export function withBodyLogExecution<T extends object>(service: T, execute: BodyLogExecution,
  encourage?: <R>(userId: string, operation: () => Promise<R>) => Promise<R>): T {
  return new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      // Purchase verification contacts the store before starting settlement.
      if (property === "verifyStorePurchase") return value.bind(target);
      if (property === "encourage" && encourage) return (userId: string, request: unknown) =>
        encourage(userId, () => value.call(target, userId, request));
      return (...args: unknown[]) => execute(() => value.apply(target, args));
    },
  });
}
