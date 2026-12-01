import { Module, type DynamicModule } from "@nestjs/common";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { CustomersController } from "./customers.controller.js";
import { CustomersService } from "./customers.service.js";

@Module({ controllers: [CustomersController] })
export class CustomersModule {
  static register(identity: Identity): DynamicModule {
    return {
      module: CustomersModule,
      providers: [{ provide: CustomersService, useValue: new CustomersService(new TenantAccess(identity)) }],
    };
  }
}
