import { BadRequestException } from "@nestjs/common";
import { amount, calendarDate, identifier, maxPaise, object, requiredText } from "../receivables/input.js";

export function invoiceInput(body: unknown) {
  const value = object(body, ["customerId", "number", "dueDate", "items"]);
  if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 100) {
    throw new BadRequestException("Enter 1 to 100 invoice lines");
  }
  const items = value.items.map((line: unknown, index: number) => {
    const item = object(line, ["description", "quantity", "unitPricePaise"]);
    const { quantity } = item;
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 100_000) {
      throw new BadRequestException("Quantity must be a whole number from 1 to 100000");
    }
    const unitPricePaise = amount(item.unitPricePaise, "unitPricePaise");
    return { position: index + 1, description: requiredText(item.description, "Description", 240),
      quantity, unitPricePaise, totalPaise: BigInt(quantity) * unitPricePaise };
  });
  const totalPaise = items.reduce((sum, line) => sum + line.totalPaise, 0n);
  if (totalPaise > maxPaise) throw new BadRequestException("Invoice exceeds the maximum total");
  return { customerId: identifier(value.customerId, "customerId"), number: requiredText(value.number, "Number", 48),
    dueDate: calendarDate(value.dueDate, "dueDate"), items, totalPaise };
}
