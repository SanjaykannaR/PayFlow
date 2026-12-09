import { sql } from "drizzle-orm";
import { activeDisputeStatuses } from "./schema.js";

export { and, asc, desc, eq, exists, gt, inArray, sql } from "drizzle-orm";
export { drizzle } from "drizzle-orm/node-postgres";

export const activeDisputeStatusSql = sql.raw(activeDisputeStatuses.map((status) => "'" + status + "'").join(","));
