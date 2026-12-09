import { Module, type DynamicModule } from "@nestjs/common";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { InvoicesController } from "./invoices.controller.js";
import { InvoicesService } from "./invoices.service.js";

@Module({ controllers: [InvoicesController] })
export class InvoicesModule {
  static register(identity: Identity): DynamicModule {
    return {
      module: InvoicesModule,
      providers: [{ provide: InvoicesService, useValue: new InvoicesService(new TenantAccess(identity)) }],
    };
  }
}
