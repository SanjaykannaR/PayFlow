import PDFDocument from "pdfkit";
import type { Report } from "./report-service.js";

export function formatted(value: string|null, unit: string) {
  if (value===null) return "Unavailable";
  if (unit!=="paise") return value+" "+unit;
  const n=BigInt(value), abs=n<0n?-n:n;
  return (n<0n?"-":"")+"INR "+(abs/100n).toLocaleString("en-IN")+"."+String(abs%100n).padStart(2,"0");
}
function cell(value: string|null) {
  const text=value??"";
  const safe=/^[\s]*[=+@-]/.test(text)&&! /^-?\d+(\.\d+)?$/.test(text)?"'"+text:text;
  return '"'+safe.replaceAll('"','""')+'"';
}
export function csv(report: Report) {
  const rows:(string|null)[][]=[[report.organization,report.title],[report.period.from,report.period.to,report.generatedAt],
    ["Metric","Unit","Selected period","Previous period","Calculation"]];
  for (const [key,[name,unit,formula]] of Object.entries(report.definitions)) rows.push([name,unit,report.metrics[key],report.previous[key],formula]);
  rows.push([],["Group",report.chartUnit],...report.chart.map(r=>[r.label,r.value]),[],["Recovery month","paise"],...report.recoveryTrend.map(r=>[r.label,r.value]),
    [],["Date","Record","Customer","Detail",report.unit,"Source"]);
  for(const r of report.items) rows.push([r.date,r.label,r.customer,r.detail,r.value,r.href]);
  return "\uFEFF"+rows.map(row=>row.map(cell).join(",")).join("\r\n")+"\r\n";
}
export function pdf(report: Report) {
  const doc=new PDFDocument({size:"A4",margin:42,info:{Title:report.title,Author:report.organization}});
  const chunks:Buffer[]=[];
  const output=new Promise<Buffer>((resolve,reject)=>doc.on("data",b=>chunks.push(b)).on("error",reject).on("end",()=>resolve(Buffer.concat(chunks))));
  const purple="#503993", ink="#252136";
  let page=0, y=0;
  function heading() {
    page++;
    doc.rect(42,38,511,4).fill(purple);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(purple).text(report.organization,42,53,{width:420});
    doc.fontSize(21).fillColor(ink).text(report.title,42,doc.y+7,{width:511});
    doc.font("Helvetica").fontSize(9).text(report.period.from+" through "+report.period.to+"   |   Generated "+report.generatedAt,42,doc.y+6);
    y=doc.y+14;
    doc.fontSize(8).fillColor("#615974").text("PayFlow AI   /   Internal financial reporting",42,780,{lineBreak:false});
    doc.text(String(page),522,780,{lineBreak:false});
  }
  function space(height:number) { if(y+height>755){doc.addPage();heading();} }
  function line(text:string,size=10) {space(28);doc.font("Helvetica-Bold").fontSize(size).fillColor(ink).text(text,42,y,{width:511});y=doc.y+8;}
  function cells(values:string[],widths:number[],header=false) {
    doc.font(header?"Helvetica-Bold":"Helvetica").fontSize(9);
    const h=Math.max(22,...values.map((s,i)=>doc.heightOfString(s,{width:widths[i]-10})+10));
    space(h);
    if(header) doc.rect(42,y,511,h).fill("#EEEAF8");
    let x=47;
    values.forEach((s,i)=>{doc.fillColor(ink).text(s,x,y+4,{width:widths[i]-10});x+=widths[i];});
    y+=h;doc.moveTo(42,y).lineTo(553,y).strokeColor("#E3DFEB").stroke();
  }
  heading();
  line("Period comparison   /   "+report.previousPeriod.from+" through "+report.previousPeriod.to);
  cells(["Metric","Selected period","Previous period"],[211,150,150],true);
  for(const [key,[name,unit]] of Object.entries(report.definitions)) cells([name,formatted(report.metrics[key],unit),formatted(report.previous[key],unit)],[211,150,150]);
  y+=16;line("Distribution   /   "+report.chartUnit);
  const max=Math.max(1,...report.chart.map(r=>Math.abs(Number(r.value))));
  for(const r of report.chart) {
    space(22);doc.font("Helvetica").fontSize(9).fillColor(ink).text(r.label,42,y,{width:115});
    doc.rect(162,y+2,Math.abs(Number(r.value))/max*220,7).fill(Number(r.value)<0?"#B25169":purple);
    doc.fillColor(ink).text(formatted(r.value,report.chartUnit),390,y,{width:160,align:"right"});y+=16;
  }
  if(!report.chart.length) line("No matching data");
  y+=12;space(80);line("Underlying records   /   "+report.total);
  const widths=[67,111,124,104,105];
  const tableHead=()=>cells(["Date","Record","Customer","Detail",report.unit==="paise"?"Amount":"Value"],widths,true);
  tableHead();
  for(const r of report.items) {
    const values=[r.date,r.label,r.customer,r.detail,formatted(r.value,report.unit)];
    doc.font("Helvetica").fontSize(9);
    const h=Math.max(22,...values.map((s,i)=>doc.heightOfString(s,{width:widths[i]-10})+10));
    if(y+h>755){doc.addPage();heading();tableHead();}
    cells(values,widths);
  }
  y += 16;
  line("Calculation notes");
  for (const note of report.notes) {
    doc.font("Helvetica").fontSize(9);
    space(doc.heightOfString(note, { width: 511 }) + 12);
    doc.fillColor(ink).text(note, 42, y, { width: 511 });
    y = doc.y + 10;
  }
  for (const [name, unit, formula] of Object.values(report.definitions)) {
    const explanation = (name + " (" + unit + ") - " + formula).replaceAll("−", "-");
    doc.font("Helvetica").fontSize(9);
    space(doc.heightOfString(explanation, { width: 511 }) + 12);
    doc.fillColor(ink).text(explanation, 42, y, { width: 511 });
    y = doc.y + 10;
  }
  doc.end();return output;
}

