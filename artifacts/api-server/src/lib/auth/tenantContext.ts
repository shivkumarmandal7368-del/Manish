import { AsyncLocalStorage } from "node:async_hooks";

export type UserRole = "user" | "admin";

export type TenantContext = {
  userId: string;
  role: UserRole;
};

const storage = new AsyncLocalStorage<TenantContext>();

export function getTenantContext(): TenantContext | undefined {
  return storage.getStore();
}

export function requireTenantUserId(): string {
  const ctx = getTenantContext();
  if (!ctx?.userId) throw new Error("Login required");
  return ctx.userId;
}

export function runWithTenant<T>(ctx: TenantContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export async function runWithTenantAsync<T>(ctx: TenantContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(ctx, fn);
}
