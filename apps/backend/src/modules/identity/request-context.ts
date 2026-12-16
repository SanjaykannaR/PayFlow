import { AsyncLocalStorage } from "node:async_hooks";

export const auditContext = new AsyncLocalStorage<{ correlationId?: string; metadata: Record<string,unknown> }>();
