import type {IncomingMessage} from "node:http";
import {BadRequestException,Body,Controller,Get,Inject,Module,Param,Patch,Post,Put,Req,type DynamicModule} from "@nestjs/common";
import {eq,sql} from "@payflow/db/queries";
import {organizationPreferences,organizations,riskThresholds} from "@payflow/db/schema";
import {requireMembership,TenantAccess,type Identity} from "../identity/tenant-access.js";
import {object} from "../receivables/input.js";
import {recordEvent} from "../receivables/audit.js";
import {uuidPipe} from "../receivables/input.js";
import {createTransport} from "nodemailer";

const defaults={defaultPaymentTermsDays:30,collectionLanguage:"en" as const,aiEnabled:true,requireApproval:true};
function profile(metadata:unknown){try{return {...JSON.parse(String(metadata||"{}"))};}catch{return {};}}
function validProfile(input:Record<string,unknown>){
  const allowed=["name","logo","contactEmail","contactPhone","billingAddress","gstin","udyam","currency","timeZone","financialYearStartMonth"];
  if(Object.keys(input).some(k=>!allowed.includes(k)))throw new BadRequestException("Unexpected organization profile field");
  const text=(key:string,max:number)=>{const v=input[key];if(v===undefined)return undefined;if(typeof v!=="string"||v.length>max||v.includes("\0"))throw new BadRequestException(`Invalid ${key}`);return v.trim()||null;};
  const name=text("name",160),logo=text("logo",2048),contactEmail=text("contactEmail",254),contactPhone=text("contactPhone",32),billingAddress=text("billingAddress",1000),gstin=text("gstin",15),udyam=text("udyam",30),currency=text("currency",3),timeZone=text("timeZone",80);
  if(input.gstin!==undefined&&gstin&&!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin.toUpperCase()))throw new BadRequestException("Enter a valid GSTIN");
  if(input.contactEmail!==undefined&&contactEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))throw new BadRequestException("Enter a valid contact email");
  if(input.name!==undefined&&!name)throw new BadRequestException("Business name is required");
  if(currency!==undefined&&currency!=="INR")throw new BadRequestException("INR is the only supported currency");
  if(timeZone)try{new Intl.DateTimeFormat("en",{timeZone});}catch{throw new BadRequestException("Enter a valid time zone");}
  const month=input.financialYearStartMonth;if(month!==undefined&&(!Number.isInteger(month)||Number(month)<1||Number(month)>12))throw new BadRequestException("Financial year start month must be 1 to 12");
  return {name,logo,contactEmail,contactPhone,billingAddress,gstin:gstin?.toUpperCase(),udyam,currency:currency??(input.currency===undefined?undefined:"INR"),timeZone,financialYearStartMonth:month};
}

class SettingsService{
  private access:TenantAccess;constructor(private identity:Identity){this.access=new TenantAccess(identity);}
  read(headers:IncomingMessage["headers"],org:string){return this.access.within(headers,org,"read",async(tx,actor)=>{
    await requireMembership(tx,org,actor,"read",false,"settings");
    const [[organization],[stored],[threshold]] = await Promise.all([
      tx.select().from(organizations).where(eq(organizations.id,org)),
      tx.select().from(organizationPreferences).where(eq(organizationPreferences.organizationId,org)),
      tx.select().from(riskThresholds).where(eq(riskThresholds.organizationId,org)),
    ]);
    const smtp=Boolean(process.env.SMTP_URL),ai=Boolean(process.env.COLLECTIONS_AI_URL||process.env.GROQ_API_KEY||process.env.OPENAI_API_KEY);
    return {profile:{id:org,name:organization.name,logo:organization.logo,...profile(organization.metadata)},preferences:stored?.preferences??defaults,
      risk:{mediumFrom:threshold?.mediumFrom??35,highFrom:threshold?.highFrom??70,revision:threshold?.revision??0},
      integrations:{smtp:{configured:smtp,managedBy:"Environment",status:smtp?"configured":"unavailable"},ai:{configured:ai,managedBy:"Environment",status:ai?"configured":"unavailable"},paymentGateway:{configured:false,status:"not integrated"},documentStorage:{configured:false,status:"not integrated"},mcp:{configured:true,status:"internal authorized tools"}},
      personal:{managedBy:"PayFlow account profile and authentication"},security:{sessionsManagedBy:"PayFlow account security"},dataManagement:{retentionDays:Number(process.env.PAYFLOW_AUDIT_RETENTION_DAYS??2555),exportAvailable:true,backupManagedBy:"Deployment database operations"}};
  });}
  saveProfile(headers:IncomingMessage["headers"],org:string,raw:unknown){const input=validProfile(object(raw,["name","logo","contactEmail","contactPhone","billingAddress","gstin","udyam","currency","timeZone","financialYearStartMonth"]));return this.access.within(headers,org,"write",async(tx,actor)=>{
    await requireMembership(tx,org,actor,"write",false,"settings");const [before]=await tx.select().from(organizations).where(eq(organizations.id,org)).for("update");
    const nextMeta={...profile(before.metadata)};for(const [key,value] of Object.entries(input))if(value!==undefined)nextMeta[key]=value;
    const [updated]=await tx.update(organizations).set({name:input.name??before.name,logo:input.logo===undefined?before.logo:input.logo,metadata:JSON.stringify(nextMeta)}).where(eq(organizations.id,org)).returning();
    await recordEvent(tx,{organizationId:org,actorId:actor,resourceId:org,action:"organization.settings_profile_updated",metadata:{fields:Object.keys(input).join(","),previousName:before.name,name:updated.name}});return {saved:true,profile:{name:updated.name,logo:updated.logo,...nextMeta}};
  });}
  savePreferences(headers:IncomingMessage["headers"],org:string,raw:unknown,partial=false){
    const changes=object(raw,Object.keys(defaults));
    return this.access.within(headers,org,"write",async(tx,actor)=>{
      await requireMembership(tx,org,actor,"write",false,"settings");
      // Serialize edits on the parent row even before preferences have been created.
      await tx.select({id:organizations.id}).from(organizations).where(eq(organizations.id,org)).for("update");
      const [old]=await tx.select().from(organizationPreferences).where(eq(organizationPreferences.organizationId,org));
      const result={...defaults,...(partial ? old?.preferences : undefined),...changes};
      if(!Number.isInteger(result.defaultPaymentTermsDays)||Number(result.defaultPaymentTermsDays)<0||Number(result.defaultPaymentTermsDays)>365||
        (result.collectionLanguage!=="en"&&result.collectionLanguage!=="ta")||typeof result.aiEnabled!=="boolean"||result.requireApproval!==true)
        throw new BadRequestException("Invalid invoice or collection defaults");
      await tx.insert(organizationPreferences).values({organizationId:org,preferences:result,updatedBy:actor}).onConflictDoUpdate({target:organizationPreferences.organizationId,set:{preferences:result,updatedBy:actor,updatedAt:sql`now()`}});
      await recordEvent(tx,{organizationId:org,actorId:actor,resourceId:org,action:"organization.settings_preferences_updated",metadata:{previousTerms:String(old?.preferences.defaultPaymentTermsDays??defaults.defaultPaymentTermsDays),paymentTerms:String(result.defaultPaymentTermsDays),aiEnabled:String(result.aiEnabled)}});return {saved:true,preferences:result};});}
  testIntegration(headers:IncomingMessage["headers"],org:string,provider:string){if(!["smtp","ai"].includes(provider))throw new BadRequestException("This integration does not support connection testing");return this.access.within(headers,org,"write",async(tx,actor)=>{
    await requireMembership(tx,org,actor,"write",false,"settings");let connected=false;
    try{if(provider==="smtp"){if(!process.env.SMTP_URL)throw new Error("SMTP is not configured");const transport=createTransport(process.env.SMTP_URL);try{await transport.verify();connected=true;}finally{transport.close();}}
      else{const endpoint=process.env.COLLECTIONS_AI_URL??"http://127.0.0.1:8000";const response=await fetch(new URL("/health",endpoint),{signal:AbortSignal.timeout(5000)});connected=response.ok;}}
    catch{connected=false;}
    await recordEvent(tx,{organizationId:org,actorId:actor,resourceId:org,action:`organization.settings_${provider}_connection_tested`,status:connected?"succeeded":"failed",metadata:{provider,connected:String(connected)}});
    return {provider,connected,status:connected?"connected":"unavailable"};});}
}
@Controller("orgs/:orgId/settings") class SettingsController{
  constructor(@Inject(SettingsService)private service:SettingsService){}
  @Get() read(@Req()r:IncomingMessage,@Param("orgId",uuidPipe)o:string){return this.service.read(r.headers,o);}
  @Put("profile") profile(@Req()r:IncomingMessage,@Param("orgId",uuidPipe)o:string,@Body()b:unknown){return this.service.saveProfile(r.headers,o,b);}
  @Put("preferences") preferences(@Req()r:IncomingMessage,@Param("orgId",uuidPipe)o:string,@Body()b:unknown){return this.service.savePreferences(r.headers,o,b);}
  @Patch("preferences") patchPreferences(@Req()r:IncomingMessage,@Param("orgId",uuidPipe)o:string,@Body()b:unknown){return this.service.savePreferences(r.headers,o,b,true);}
  @Post("test/:provider") test(@Req()r:IncomingMessage,@Param("orgId",uuidPipe)o:string,@Param("provider")p:string){return this.service.testIntegration(r.headers,o,p);}
}
@Module({controllers:[SettingsController]})export class SettingsModule{static register(identity:Identity):DynamicModule{return{module:SettingsModule,providers:[{provide:SettingsService,useValue:new SettingsService(identity)}]};}}
