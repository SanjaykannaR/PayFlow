import { BadRequestException } from "@nestjs/common";

export type CustomerInput = { name?: string; email?: string | null };

export function parseCustomerInput(value: unknown, mode: "create"): CustomerInput & { name: string };
export function parseCustomerInput(value: unknown, mode: "update"): CustomerInput;
export function parseCustomerInput(value: unknown, mode: "create" | "update"): CustomerInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException("Expected a customer object");
  }
  const keys = Object.keys(value);
  if (!keys.length || keys.some((key) => key !== "name" && key !== "email")) {
    throw new BadRequestException("Provide only customer name and email fields");
  }
  const input: CustomerInput = {};
  if ("name" in value || mode === "create") {
    const name = "name" in value && typeof value.name === "string" ? value.name.trim() : "";
    if (!name || name.length > 160 || name.includes("\0")) {
      throw new BadRequestException("Name must contain 1 to 160 characters");
    }
    input.name = name;
  }
  if ("email" in value) {
    if (value.email === null) {
      input.email = null;
    } else {
      const email = typeof value.email === "string" ? value.email.trim() : "";
      if (email.length > 254 || !/^[^\s@\u0000-\u001f]+@[^\s@\u0000-\u001f]+\.[^\s@\u0000-\u001f]+$/u.test(email)) {
        throw new BadRequestException("Enter a valid billing email");
      }
      input.email = email;
    }
  }
  return input;
}
