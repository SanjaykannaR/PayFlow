import PDFDocument from "pdfkit";
import type { InvoicesService } from "./invoices.service.js";

type PrintInvoice = Awaited<ReturnType<InvoicesService["pdfData"]>>;
const purple = "#4F3E9B";
const ink = "#231D36";
const muted = "#615974";
const soft = "#F1EDF9";
const line = "#DDD6EC";
const start = 42;
const width = 511;

function money(paise: string) {
  const value = BigInt(paise);
  return `INR ${(value / 100n).toLocaleString("en-IN")}.${String(value % 100n).padStart(2, "0")}`;
}

function date(value: string | Date | null) {
  return value ? new Date(value).toISOString().slice(0, 10) : "Not issued";
}

export async function invoicePdf(invoice: PrintInvoice): Promise<Buffer> {
  const document = new PDFDocument({ size: "A4", margin: start, bufferPages: true, info: {
    Title: `Invoice ${invoice.number}`, Author: invoice.parties.seller,
  } });
  const chunks: Buffer[] = [];
  const output = new Promise<Buffer>((resolve, reject) => {
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.once("end", () => resolve(Buffer.concat(chunks)));
    document.once("error", reject);
  });

  function label(value: string, x: number, y: number, max = width) {
    document.font("Helvetica-Bold").fontSize(9).fillColor(purple).text(value, x, y, { width: max });
  }
  function text(value: string, x: number, y: number, max: number, align: "left" | "right" = "left") {
    document.font("Helvetica").fontSize(9).fillColor(ink).text(value, x, y, { width: max, align });
  }
  function title(continued = false) {
    document.rect(start, start, width, 4).fill(purple);
    document.font("Helvetica-Bold").fontSize(25).fillColor(ink).text(continued ? "Invoice continued" : "Invoice", start, 62, { width: 235 });
    document.font("Helvetica-Bold").fontSize(12).fillColor(purple)
      .text(invoice.number, start + 240, 68, { width: width - 240, align: "right" });
    const state = { draft: "Draft preview", issued: "Issued", cancelled: "Cancelled", written_off: "Written off" }[invoice.status];
    document.font("Helvetica").fontSize(9).fillColor(muted)
      .text(state, start + 250, document.y + 3, { width: width - 250, align: "right" });
    return Math.max(108, document.y + 16);
  }
  function rule(y: number) {
    document.strokeColor(line).lineWidth(0.55).moveTo(start, y).lineTo(start + width, y).stroke();
  }
  let y = title();
  const right = start + 265;
  const parties = [
    { label: "From", title: invoice.parties.seller, details: [invoice.sellerGstin && `GSTIN ${invoice.sellerGstin}`, invoice.sellerAddress], x: start },
    { label: "Bill to", title: invoice.parties.buyer, details: [invoice.parties.buyerGstin && `GSTIN ${invoice.parties.buyerGstin}`, invoice.parties.buyerAddress], x: right },
  ];
  let bottom = y;
  for (const party of parties) {
    label(party.label, party.x, y, 245);
    document.font("Helvetica-Bold").fontSize(11).fillColor(ink).text(party.title, party.x, y + 16, { width: 245 });
    for (const part of party.details) if (part) text(part, party.x, document.y + 4, 245);
    bottom = Math.max(bottom, document.y);
  }
  y = bottom + 15;
  rule(y);
  y += 11;
  label("Issue date", start, y, 110);
  text(date(invoice.issuedAt), start, y + 13, 110);
  label("Due date", start + 120, y, 125);
  text(invoice.dueDate, start + 120, y + 13, 125);
  if (invoice.placeOfSupply) {
    label("Place of supply", right, y, 240);
    text(invoice.placeOfSupply, right, y + 13, 240);
  }
  y = Math.max(y + 41, document.y + 14);

  const columns = [0, 168, 212, 295, 357, 418];
  const cellWidths = [158, 34, 73, 55, 55, 83];
  function tableHeader() {
    document.rect(start, y, width, 23).fill(soft);
    ["Description", "Qty", "Unit price", "Discount", "GST", "Line total"].forEach((heading, index) =>
      label(heading, start + columns[index] + 5, y + 7));
    y += 29;
  }
  tableHeader();
  for (const item of invoice.items) {
    const description = item.taxCode ? `${item.description}\n${item.kind === "service" ? "SAC" : "HSN"} ${item.taxCode}` : item.description;
    const cells = [description, String(item.quantity), money(item.unitPricePaise), money(item.discountPaise),
      `${item.gstRateBps / 100}%\n${money(item.taxPaise)}`, money(item.totalPaise)];
    document.font("Helvetica").fontSize(9);
    const rowHeight = Math.max(27, ...cells.map((value, index) => document.heightOfString(value, { width: cellWidths[index] }) + 12));
    if (y + rowHeight > 759) { document.addPage(); y = title(true); tableHeader(); }
    cells.forEach((value, index) => text(value, start + columns[index] + 5, y, cellWidths[index], index > 0 ? "right" : "left"));
    y += rowHeight;
    rule(y - 3);
    y += 5;
  }
  if (y > 570) { document.addPage(); y = title(true); }
  y += 14;
  const totals = [
    ["Pre-tax after discount", String(BigInt(invoice.totalPaise) - BigInt(invoice.taxPaise))],
    ...(invoice.gstMode === "inter" ? [["IGST", invoice.taxComponents.igst]]
      : invoice.gstMode === "none" ? [["GST", invoice.taxPaise]]
      : [["CGST", invoice.taxComponents.cgst], [invoice.gstMode === "union" ? "UTGST" : "SGST", invoice.taxComponents.local]]),
    ["Invoice total", invoice.totalPaise], ["Paid", invoice.paidPaise], ["Credits", invoice.creditPaise],
    ...(invoice.writeOffPaise !== "0" ? [["Written off", invoice.writeOffPaise]] : []),
    ["Outstanding", invoice.balancePaise],
  ];
  for (const [name, value] of totals) {
    if (name === "Outstanding") document.rect(right, y - 4, 246, 19).fill(soft);
    label(name, right + 5, y, 130);
    text(money(value), right + 136, y, 105, "right");
    y += 18;
  }
  if (invoice.notes) {
    if (y > 718) { document.addPage(); y = title(true); }
    label("Notes", start, y + 4);
    text(invoice.notes, start, y + 17, width);
  }

  const pages = document.bufferedPageRange();
  for (let index = 0; index < pages.count; index++) {
    document.switchToPage(pages.start + index);
    const bottomMargin = document.page.margins.bottom;
    document.page.margins.bottom = 0;
    rule(792);
    document.font("Helvetica").fontSize(8).fillColor(muted)
      .text(`PayFlow AI  |  Page ${index + 1} of ${pages.count}`, start, 800, { width, align: "right", lineBreak: false });
    document.page.margins.bottom = bottomMargin;
  }
  document.end();
  return output;
}
