import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const n8nToken = Deno.env.get("DOINGLIO_SQL_N8N_TOKEN") || "";
const workerToken = Deno.env.get("DOINGLIO_SQL_WORKER_TOKEN") || "";
const db = createClient(url, serviceKey, { auth: { persistSession: false } });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const fail = (error: string, status = 400) => json({ ok: false, error }, status);
const validUuid = (s: unknown) => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
async function equals(a: string, b: string) {
  if (!a || !b) return false;
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", new TextEncoder().encode(a)), crypto.subtle.digest("SHA-256", new TextEncoder().encode(b))]);
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let mismatch = xa.length ^ ya.length;
  for (let i = 0; i < xa.length; i++) mismatch |= xa[i] ^ ya[i];
  return mismatch === 0;
}
function hasAccess(row: any, station: number) {
  const validPayment = row?.payment_exempt === true || (!!row?.paid_until && Date.parse(row.paid_until) > Date.now());
  const stations = Array.isArray(row?.station_ids) ? row.station_ids.map(Number) : [];
  return row?.enabled === true && validPayment && stations.includes(station);
}
async function permitted(phone: string, station: number) {
  const { data, error } = await db.from("doinglio_phone_access")
    .select("enabled,payment_exempt,paid_until,station_ids")
    .eq("phone_e164", phone).eq("specialist_key", "capitan-rodolfo").maybeSingle();
  if (error) throw new Error("ACCESS_LOOKUP_FAILED");
  return hasAccess(data, station);
}
async function workerIdentity(body:any){
  const id=String(body.installation_id||"");
  const database=String(body.database_name||"").trim();
  const proof=String(body.read_key||"");
  if(!validUuid(id)||!database||!/^[0-9a-f]{64}$/.test(proof))return null;
  const {data,error}=await db.from("doinglio_core_installations").select("installation_id,database_name,station_ids,phone_read_key_hash")
    .eq("installation_id",id).eq("database_name",database).eq("specialist_key","capitan-rodolfo").maybeSingle();
  if(error||!data?.phone_read_key_hash)return null;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(proof))),x=>x.toString(16).padStart(2,"0")).join("");
  if(!(await equals(hash,String(data.phone_read_key_hash))))return null;
  return data;
}
Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return fail("POST_REQUIRED", 405);
  if (!n8nToken || !workerToken || !serviceKey) return fail("NOT_CONFIGURED", 503);
  const supplied = req.headers.get("x-doinglio-token") || "";
  const [isN8n, isWorker] = await Promise.all([equals(supplied, n8nToken), equals(supplied, workerToken)]);
  if (!isN8n && !isWorker) return fail("UNAUTHORIZED", 401);
  let body: any;
  try { body = await req.json(); } catch { return fail("INVALID_JSON"); }
  const action = String(body?.action || "");
  try {
    if (action === "health") return json({ok:true, configured:true, role:isWorker?"worker":"n8n"});
    if (action === "link_installation") {
      // Solo el conector local con la clave protegida del trabajador puede registrar
      // una instalación. El teléfono debe estar previamente aprobado como administrador.
      if (!isWorker) return fail("WORKER_REQUIRED",403);
      const phone=String(body.phone||"").replace(/[^0-9]/g,"");
      const installationId=String(body.installation_id||"");
      const database=String(body.database_name||"").trim().slice(0,120);
      const stations=Array.isArray(body.station_ids)
        ? [...new Set(body.station_ids.map(Number))].sort((a,b)=>a-b):[];
      if (!/^\d{9,15}$/.test(phone)||!validUuid(installationId)||!database||
          !stations.length||stations.length>64||
          stations.some(n=>!Number.isSafeInteger(n)||n<1||n>2147483647)||
          body.confirmed!==true) return fail("INVALID_LINK_REQUEST",400);
      const {data:access,error:lookupError}=await db.from("doinglio_phone_access")
        .select("enabled,payment_exempt,paid_until,access_role")
        .eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
      if(lookupError)return fail("ACCESS_LOOKUP_FAILED",500);
      if(!access?.enabled||!["admin","owner"].includes(String(access.access_role))||
        !(access.payment_exempt===true||(access.paid_until&&Date.parse(access.paid_until)>Date.now())))
        return fail("ADMIN_NOT_AUTHORIZED",403);
      // Existing approved registration is selected by administrator and database.
      const {data:existing,error:existingError}=await db.from("doinglio_core_installations")
        .select("installation_id,admin_phone_e164,database_name,station_ids,phone_read_key_hash")
        .eq("specialist_key","capitan-rodolfo").eq("admin_phone_e164",phone).ilike("database_name",database).maybeSingle();
      if(existingError)return fail("INSTALLATION_LOOKUP_FAILED",500);
      if(!existing)return fail("INSTALLATION_NOT_PREAPPROVED",403);
      if(database.toLowerCase()!==String(existing.database_name).toLowerCase()||!stations.every(n=>existing.station_ids.includes(n)))return fail("INSTALLATION_ROUTE_MISMATCH",403);
      if(existing.installation_id!==installationId&&existing.phone_read_key_hash)return fail("INSTALLATION_ALREADY_ENROLLED",409);
      return json({ok:true,linked:true,specialist_key:"capitan-rodolfo",installation_id:existing.installation_id,station_ids:stations});
    }
    if (action === "installation_phone_directory") {
      // La clave del worker por sí sola no concede acceso al directorio.
      // El enrolamiento inicial requiere la identidad exacta del vínculo local existente.
      if (!isWorker) return fail("WORKER_REQUIRED",403);
      const id=String(body.installation_id||""), phone=String(body.phone||""), database=String(body.database_name||"").trim();
      const proof=String(body.read_key||"");
      const stations=Array.isArray(body.station_ids)?[...new Set(body.station_ids.map(Number))].sort((a,b)=>a-b):[];
      if(!validUuid(id)||!/^\d{9,15}$/.test(phone)||!database||database.length>120||!/^[0-9a-f]{64}$/.test(proof)||
         !stations.length||stations.length>64||stations.some(s=>!Number.isSafeInteger(s)||s<1||s>2147483647))return fail("INVALID_DIRECTORY_REQUEST",400);
      // Exact installation ownership and active SQL database; station IDs alone are not unique.
      const {data:installation,error:ie}=await db.from("doinglio_core_installations")
        .select("installation_id,admin_phone_e164,database_name,station_ids,phone_read_key_hash")
        .eq("installation_id",id).eq("specialist_key","capitan-rodolfo").maybeSingle();
      if(ie)return fail("INSTALLATION_LOOKUP_FAILED",500);
      if(!installation||installation.admin_phone_e164!==phone||String(installation.database_name).toLowerCase()!==database.toLowerCase()||
         !Array.isArray(installation.station_ids)||!stations.every(s=>installation.station_ids.map(Number).includes(s)))
        return fail("INSTALLATION_NOT_AUTHORIZED",403);
      const {data:admin,error:ae}=await db.from("doinglio_phone_access").select("phone_e164,enabled,payment_exempt,paid_until,station_ids,access_role")
        .eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
      if(ae)return fail("ACCESS_LOOKUP_FAILED",500);
      if(!["admin","owner"].includes(String(admin?.access_role))||!stations.every(s=>hasAccess(admin,s)))return fail("ADMIN_NOT_AUTHORIZED",403);
      const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(proof)));
      const hash=Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("");
      if(installation.phone_read_key_hash){
        if(!(await equals(String(installation.phone_read_key_hash),hash)))return fail("INSTALLATION_KEY_MISMATCH",403);
      }else{
        // One time enrolment; no permission, station or phone changes.
        const {data:enrolled,error:ee}=await db.from("doinglio_core_installations").update({phone_read_key_hash:hash})
          .eq("installation_id",id).eq("specialist_key","capitan-rodolfo").eq("admin_phone_e164",phone)
          .eq("database_name",installation.database_name).is("phone_read_key_hash",null).select("installation_id").maybeSingle();
        if(ee||!enrolled)return fail("INSTALLATION_KEY_ENROLLMENT_FAILED",409);
      }
      const {data:bindings,error:be}=await db.from("doinglio_phone_installation_access")
        .select("phone_e164,database_name").eq("installation_id",id).eq("specialist_key","capitan-rodolfo").limit(201);
      if(be)return fail("DIRECTORY_LOOKUP_FAILED",500);
      if((bindings||[]).length>200)return fail("DIRECTORY_LIMIT",422);
      const bound=[...new Set((bindings||[]).filter(b=>String(b.database_name).toLowerCase()===database.toLowerCase()&&/^\d{9,15}$/.test(String(b.phone_e164))&&b.phone_e164!==phone).map(b=>String(b.phone_e164)))];
      let subscribers:any[]=[];
      if(bound.length){
        const {data:rows,error:re}=await db.from("doinglio_phone_access")
          .select("phone_e164,enabled,payment_exempt,paid_until,station_ids,access_role").eq("specialist_key","capitan-rodolfo").in("phone_e164",bound);
        if(re)return fail("DIRECTORY_LOOKUP_FAILED",500);
        subscribers=(rows||[]).filter(row=>bound.includes(String(row.phone_e164)));
      }
      const directory=[admin,...subscribers].flatMap(row=>{
        const ids=stations.filter(s=>Array.isArray(row.station_ids)&&row.station_ids.map(Number).includes(s));
        if(!ids.length)return [];
        return [{phone:String(row.phone_e164),role:String(row.access_role),station_ids:ids,
          status:row.enabled!==true?"disabled":ids.every(s=>hasAccess(row,s))?"active":"expired"}];
      });
      return json({ok:true,database_name:installation.database_name,station_ids:stations,phones:directory});
    }
    if (action === "enqueue") {
      if (!isN8n) return fail("FORBIDDEN",403);
      const phone = String(body.phone || "").replace(/[^0-9]/g, "");
      const waId = String(body.wa_message_id || "").trim();
      const question = String(body.question || "").trim().slice(0,1000);
      const station = Number(body.idEstacion);
      if (!/^\d{8,16}$/.test(phone) || !waId || waId.length > 250 || !question || !Number.isSafeInteger(station) || station<=0)
        return fail("INVALID_INPUT");
      if (String(body.intent) !== "station_circuit") return fail("INTENT_NOT_ALLOWED",403);
      if (!(await permitted(phone, station))) return fail("PHONE_OR_STATION_NOT_AUTHORIZED",403);
      const existing = await db.from("doinglio_sql_question_queue").select("id,status").eq("wa_message_id",waId).eq("specialist_key","capitan-rodolfo").maybeSingle();
      if (existing.error) throw new Error("QUEUE_LOOKUP_FAILED");
      if (existing.data) return json({ok:true,id:existing.data.id,status:existing.data.status,duplicate:true});
      const {data,error} = await db.from("doinglio_sql_question_queue").insert({
        wa_message_id:waId,phone_e164:phone,specialist_key:"capitan-rodolfo",
        question,intent:"station_circuit",result_metadata:{idEstacion:station,source:"n8n"}
      }).select("id,status").single();
      if (error && error.code === "23505") {
        const again = await db.from("doinglio_sql_question_queue").select("id,status").eq("wa_message_id",waId).eq("specialist_key","capitan-rodolfo").single();
        if (!again.error) return json({ok:true,...again.data,duplicate:true});
      }
      if (error) throw new Error("ENQUEUE_FAILED");
      return json({ok:true,id:data.id,status:data.status});
    }
    if(action==="station_signal"){
      if(!isWorker)return fail("FORBIDDEN",403);
      const identity=await workerIdentity(body);
      const station=Number(body.station_id);
      if(!identity||!Number.isSafeInteger(station)||!identity.station_ids.includes(station))return fail("INSTALLATION_NOT_AUTHORIZED",403);
      const label=String(body.station_name||"").replace(/[\r\n\t]/g," ").trim().slice(0,100);
      const now=new Date().toISOString();
      const {data,error}=await db.from("doinglio_station_instances").update({listening_at:now,...(label?{station_name:label}:{})})
        .eq("installation_id",identity.installation_id).eq("database_name",identity.database_name).eq("station_id",station).select("instance_id").maybeSingle();
      if(error||!data)return fail("UNLINKED_STATION",403);
      const {error:ie}=await db.from("doinglio_core_installations").update({worker_verified_at:now,last_seen_at:now}).eq("installation_id",identity.installation_id);
      if(ie)return fail("SIGNAL_UPDATE_FAILED",500);
      return json({ok:true});
    }
    if (action === "claim") {
      if (!isWorker) return fail("FORBIDDEN",403);
      const identity=await workerIdentity(body);
      if(!identity)return fail("INSTALLATION_NOT_AUTHORIZED",403);
      const {data,error} = await db.rpc("doinglio_sql_claim_next",{p_installation_id:identity.installation_id,p_database_name:identity.database_name});
      if(error) throw new Error("CLAIM_FAILED");
      for(const job of (data||[])){
        const station=Number(job.result_metadata?.idEstacion);
        if (!Number.isSafeInteger(station) || !(await permitted(job.phone_e164,station))) {
          await db.from("doinglio_sql_question_queue").update({status:"failed",completed_at:new Date().toISOString(),reply_text:"Acceso no autorizado o estación no permitida."}).eq("id",job.id).eq("status","claimed");
          continue;
        }
        return json({ok:true,job:{id:job.id,installation_id:job.installation_id,instance_id:job.instance_id,database_name:job.database_name,intent:job.intent,idEstacion:station,fecha:typeof job.result_metadata?.fecha==="string"?job.result_metadata.fecha:null,...(job.intent==="dispatches_detail"?{cantidad:job.result_metadata?.cantidad,database_name:job.result_metadata?.database_name,format:job.result_metadata?.format}:job.intent==="product_stock"?{producto:job.result_metadata?.producto,ubicacion:job.result_metadata?.ubicacion,database_name:job.result_metadata?.database_name,format:job.result_metadata?.format}:job.intent==="collection_report"?{fechaDesde:job.result_metadata?.fechaDesde,fechaHasta:job.result_metadata?.fechaHasta,turnoDesde:job.result_metadata?.turnoDesde,turnoHasta:job.result_metadata?.turnoHasta,database_name:job.result_metadata?.database_name,format:job.result_metadata?.format}:{})}});
      }
      return json({ok:true,job:null});
    }
    if (action === "complete") {
      if (!isWorker) return fail("FORBIDDEN",403);
      if (!validUuid(body.id)) return fail("INVALID_ID");
      const identity=await workerIdentity(body);
      if(!identity)return fail("INSTALLATION_NOT_AUTHORIZED",403);
      const ok = body.ok === true;
      const reply = String(body.reply_text || "").trim().slice(0,3500);
      if (!reply) return fail("REPLY_REQUIRED");
      const metadata = body.summary && typeof body.summary==="object" && !Array.isArray(body.summary) ? body.summary : {};
      const sanitized:any={};
      for (const k of ["idEstacion","fecha","tanks","hoses","dispatches","receipts","source"]) {
        if(k in metadata && (typeof metadata[k]==="string" || typeof metadata[k]==="number")) sanitized[k]=metadata[k];
      }
      // Preserve authorized station/date on success AND failure so WhatsApp
      // can validate the ownership of a previous result. A worker failure
      // previously replaced metadata with {} and misreported authorization.
      const existing=await db.from("doinglio_sql_question_queue")
        .select("intent,result_metadata").eq("id",body.id).eq("installation_id",identity.installation_id).eq("database_name",identity.database_name).eq("status","claimed").maybeSingle();
      if(existing.error) throw new Error("COMPLETE_LOOKUP_FAILED");
      if(!existing.data) return fail("JOB_NOT_CLAIMED",409);
      const saved=existing.data.result_metadata||{};
      const keep:any={};
      for(const k of ["idEstacion","fecha","source","instance_id","installation_id","database_name"]){
        if(typeof saved[k]==="number" || typeof saved[k]==="string") keep[k]=saved[k];
      }
      // Detail contract: never overwrite station/date/quantity/format with worker input.
      if(existing.data.intent==="dispatches_detail"){
        for(const k of ["cantidad","format","database_name"]) if(typeof saved[k]==="string"||typeof saved[k]==="number") keep[k]=saved[k];
        if(ok){
          if(metadata.idEstacion!==saved.idEstacion||String(metadata.fecha||"")!==String(saved.fecha||"")||
             metadata.cantidad!==saved.cantidad||String(metadata.database_name).toLowerCase()!==String(saved.database_name).toLowerCase()||
             metadata.format!==saved.format||metadata.source!=="dbo.Despachos.FECHA"||
             !Array.isArray(metadata.rows)||metadata.rows.length>Number(saved.cantidad)||
             !Array.isArray(metadata.columns)||!metadata.columns.length||metadata.columns.length>300||
             metadata.columns.some((c:any)=>typeof c!=="string"||!c||c.length>128)||new Set(metadata.columns).size!==metadata.columns.length||
             metadata.rows.length!==metadata.dispatches||
             metadata.rows.some((row:any)=>!row||typeof row!=="object"||Array.isArray(row)||metadata.columns.some((c:string)=>!Object.prototype.hasOwnProperty.call(row,c)||!(row[c]===null||["string","number","boolean"].includes(typeof row[c]))))||
             JSON.stringify(metadata.rows).length>250000) {
            const {error:failed}=await db.from("doinglio_sql_question_queue").update({status:"failed",completed_at:new Date().toISOString(),reply_text:"El detalle SQL no pudo verificarse o supera el tamaño permitido; pedí menos registros.",result_metadata:keep}).eq("id",body.id).eq("installation_id",identity.installation_id).eq("database_name",identity.database_name).eq("status","claimed");
            if(failed) throw new Error("DETAIL_VALIDATION_FAILED");
            return json({ok:true,id:body.id,verified:false});
          }
          sanitized.columns=metadata.columns;
          if(saved.format==="xlsx") sanitized.rows=metadata.rows;
          sanitized.dispatches=metadata.rows.length;
        }
        delete sanitized.idEstacion;delete sanitized.fecha;
      }
      if(existing.data.intent==="collection_report"){
        for(const k of ["fechaDesde","fechaHasta","turnoDesde","turnoHasta","format","database_name"])if(typeof saved[k]==="string"||typeof saved[k]==="number")keep[k]=saved[k];
        if(ok){
          const columns=["Fecha","Turno","DeclaraEfe","DeclaraChe","DeclaraDol","DeclaraTar","Vales","ContraVale","TotalMV"];
          const normalizedDate=(value:any)=>{
            if(typeof value!=="string")return "";
            const iso=value.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[ T])/);
            if(iso)return iso[1]+"-"+iso[2]+"-"+iso[3];
            const dmy=value.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:$|[ T])/);
            return dmy?dmy[3]+"-"+dmy[2].padStart(2,"0")+"-"+dmy[1].padStart(2,"0"):"";
          };
          if(saved.idEstacion!==1||metadata.idEstacion!==1||metadata.fechaDesde!==saved.fechaDesde||metadata.fechaHasta!==saved.fechaHasta||
             metadata.turnoDesde!==saved.turnoDesde||metadata.turnoHasta!==saved.turnoHasta||
             String(metadata.database_name).toLowerCase()!==String(saved.database_name).toLowerCase()||
             metadata.format!==saved.format||metadata.source!=="dbo.SalCaj+MP_OrdenPago+YPF_PaymentIntention"||
             !Array.isArray(metadata.rows)||metadata.rows.length>1000||metadata.rows.length!==metadata.row_count||
             !Array.isArray(metadata.columns)||JSON.stringify(metadata.columns)!==JSON.stringify(columns)||
             metadata.rows.some((row:any)=>{
               if(!row||typeof row!=="object"||Array.isArray(row)||columns.some(c=>!Object.prototype.hasOwnProperty.call(row,c)||!(row[c]===null||["string","number","boolean"].includes(typeof row[c]))))return true;
               const date=normalizedDate(row.Fecha),turn=Number(row.Turno);
               return !date||date<saved.fechaDesde||date>saved.fechaHasta||row.Turno===null||row.Turno===""||!Number.isSafeInteger(turn)||turn<saved.turnoDesde||turn>saved.turnoHasta;
             })||JSON.stringify(metadata.rows).length>250000){
            const {error:failed}=await db.from("doinglio_sql_question_queue").update({status:"failed",completed_at:new Date().toISOString(),reply_text:"El resultado SQL de recaudación no pudo verificarse o supera el tamaño permitido.",result_metadata:keep}).eq("id",body.id).eq("installation_id",identity.installation_id).eq("database_name",identity.database_name).eq("status","claimed");
            if(failed)throw new Error("COMPLETE_FAILED");
            return json({ok:true,verified:false});
          }
          sanitized.columns=metadata.columns;
          sanitized.rows=metadata.rows;
          sanitized.row_count=metadata.rows.length;
        }
        delete sanitized.idEstacion;delete sanitized.fecha;
      }
      if(existing.data.intent==="product_stock"){
        for(const k of ["producto","ubicacion","format","database_name"]) if(typeof saved[k]==="string") keep[k]=saved[k];
        if(ok){
          const locations=saved.ubicacion==="ambos"?["gondola","deposito"]:[saved.ubicacion];
          if(metadata.idEstacion!==saved.idEstacion||metadata.fecha!==saved.fecha||
             metadata.producto!==saved.producto||metadata.ubicacion!==saved.ubicacion||
             String(metadata.database_name).toLowerCase()!==String(saved.database_name).toLowerCase()||
             metadata.format!==saved.format||metadata.source!=="dbo.PA_ESTADISSTOCKAFECHAPORDEPOSITO"||
             !Array.isArray(metadata.rows)||metadata.rows.length>100||
             !Array.isArray(metadata.columns)||metadata.columns.length<3||metadata.columns.length>300||
             !metadata.columns.includes("_Ubicacion")||!metadata.columns.includes("_Resultado")||
             metadata.columns.some((c:any)=>typeof c!=="string"||!c||c.length>128)||new Set(metadata.columns).size!==metadata.columns.length||
             metadata.rows.length!==metadata.row_count||
             metadata.rows.some((row:any)=>!row||typeof row!=="object"||Array.isArray(row)||!locations.includes(row._Ubicacion)||!Number.isSafeInteger(row._Resultado)||row._Resultado<1||metadata.columns.some((c:string)=>!Object.prototype.hasOwnProperty.call(row,c)||!(row[c]===null||["string","number","boolean"].includes(typeof row[c]))))||
             JSON.stringify(metadata.rows).length>250000){
            const {error:failed}=await db.from("doinglio_sql_question_queue").update({status:"failed",completed_at:new Date().toISOString(),reply_text:"El resultado SQL de stock no pudo verificarse o supera el tamaño permitido.",result_metadata:keep}).eq("id",body.id).eq("installation_id",identity.installation_id).eq("database_name",identity.database_name).eq("status","claimed");
            if(failed)throw new Error("STOCK_VALIDATION_FAILED");
            return json({ok:true,id:body.id,verified:false});
          }
          sanitized.columns=metadata.columns;
          sanitized.rows=metadata.rows;
          sanitized.row_count=metadata.rows.length;
        }
        delete sanitized.idEstacion;delete sanitized.fecha;
      }
      const {data,error}=await db.from("doinglio_sql_question_queue")
        .update({status:ok?"answered":"failed",reply_text:reply,completed_at:new Date().toISOString(),
          result_metadata:{...keep,...sanitized}})
        .eq("id",body.id).eq("installation_id",identity.installation_id).eq("database_name",identity.database_name).eq("status","claimed").select("id").maybeSingle();
      if(error) throw new Error("COMPLETE_FAILED");
      if(!data) return fail("JOB_NOT_CLAIMED",409);
      return json({ok:true,id:data.id});
    }
    if (action === "result") {
      if (!isN8n) return fail("FORBIDDEN",403);
      if (!validUuid(body.id)) return fail("INVALID_ID");
      const {data,error}=await db.from("doinglio_sql_question_queue")
        .select("id,status,reply_text,result_metadata,completed_at").eq("id",body.id).maybeSingle();
      if(error) throw new Error("RESULT_FAILED");
      if(!data) return fail("NOT_FOUND",404);
      return json({ok:true,...data});
    }
    return fail("UNKNOWN_ACTION");
  } catch(e) {
    console.error("doinglio-sql-queue error:", String(e).replace(/\d{8,}/g,"[redacted]"));
    return fail("INTERNAL_ERROR",500);
  }
});
