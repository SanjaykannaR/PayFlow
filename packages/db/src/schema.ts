import { pgSchema, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

export const payflow = pgSchema("payflow");

export const organizations = payflow.table("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 160 }).notNull(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
