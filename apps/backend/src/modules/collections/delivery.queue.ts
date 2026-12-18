import { Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { Queue, Worker, type RedisOptions } from "bullmq";
import { identifier, object } from "../receivables/input.js";
import { DeliveryService, type DeliveryJob } from "./delivery.service.js";

type ReminderQueue = Queue<DeliveryJob, void, "deliver", DeliveryJob, void, "deliver">;

function connectionOptions(raw: string): RedisOptions {
  const url = new URL(raw);
  if (!["redis:", "rediss:"].includes(url.protocol)) throw new Error("REDIS_URL must use Redis or TLS Redis");
  const db = Number(url.pathname.slice(1));
  if (!Number.isSafeInteger(db) || db < 0) throw new Error("Invalid Redis database");
  return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 6379), db,
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined, tls: url.protocol === "rediss:" ? {} : undefined };
}

export class DeliveryQueue implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryQueue.name);
  private queue?: ReminderQueue;
  private worker?: Worker<DeliveryJob>;
  private interval?: NodeJS.Timeout;
  private dispatch?: Promise<void>;
  private queueUnavailable = false;

  constructor(private readonly deliveries: DeliveryService) {}

  onModuleInit() {
    if (!process.env.REDIS_URL || process.env.PAYFLOW_DISABLE_REMINDER_DELIVERY === "1") return;
    const connection = connectionOptions(process.env.REDIS_URL);
    const queue = this.queue = new Queue<DeliveryJob, void, "deliver", DeliveryJob, void, "deliver">("payflow-reminder-delivery", {
      connection: { ...connection, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
    });
    this.worker = new Worker<DeliveryJob>(queue.name, async (job) => {
      const input = object(job.data, ["organizationId", "deliveryId"]);
      const organizationId = identifier(input.organizationId, "organizationId");
      const deliveryId = identifier(input.deliveryId, "deliveryId");
      if (job.name !== "deliver" || job.id !== `${organizationId}-${deliveryId}`) return;
      await this.deliveries.process({ organizationId, deliveryId });
    }, { connection, concurrency: 2 });
    const unavailable = () => {
      if (!this.queueUnavailable) this.logger.warn("Reminder queue unavailable. Delivery intents are retained in PostgreSQL.");
      this.queueUnavailable = true;
    };
    queue.on("error", unavailable);
    this.worker.on("error", unavailable);
    const publish = () => {
      if (this.dispatch) return;
      this.dispatch = this.deliveries.pending().then(async (rows) => {
        if (rows.length) await queue.addBulk(rows.map((data) => ({ name: "deliver", data,
          opts: { jobId: `${data.organizationId}-${data.deliveryId}`, attempts: 3, backoff: { type: "exponential", delay: 1000 },
            removeOnComplete: true, removeOnFail: true } })));
        this.queueUnavailable = false;
      }).catch(unavailable).finally(() => { this.dispatch = undefined; });
    };
    this.interval = setInterval(publish, 2000);
    this.interval.unref();
    publish();
  }

  async onModuleDestroy() {
    clearInterval(this.interval);
    await this.dispatch;
    await Promise.all([this.worker?.close(), this.queue?.close()]);
  }
}
