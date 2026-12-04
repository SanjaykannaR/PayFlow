import { Module, type DynamicModule } from "@nestjs/common";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { InvoicesController } from "./invoices.controller.js";
import { InvoicesService } from "./invoices.service.js";
import { InvoiceRecords } from "./invoice-records.js";
import { InvoiceExtraction } from "./invoice-extraction.js";
import { InvoiceRecurrence } from "./invoice-recurrence.js";
import { InvoiceOperationsController } from "./invoice-operations.controller.js";

@Module({ controllers: [InvoiceOperationsController, InvoicesController] })
export class InvoicesModule {
  static register(identity: Identity): DynamicModule {
    return {
      module: InvoicesModule,
      providers: [
        { provide: InvoicesService, useValue: new InvoicesService(new TenantAccess(identity)) },
        { provide: InvoiceRecords, useValue: new InvoiceRecords(new TenantAccess(identity)) },
        { provide: InvoiceExtraction, useValue: new InvoiceExtraction(identity) },
        { provide: InvoiceRecurrence, useValue: new InvoiceRecurrence(identity) },
      ],
    };
  }
}
