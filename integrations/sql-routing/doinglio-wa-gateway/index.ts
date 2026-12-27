
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2";
const sb=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
const reply=(d:unknown,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const digits=(s:any)=>String(s??"").replace(/\D/g,"");
const secure=(a:string,b:string)=>{if(a.length!==b.length||!a.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;};
const normalize=(s:string)=>s.toLocaleLowerCase("es-AR").normalize("NFD").replace(/[\u0300-\u036f]/g,"");
const texts:Record<string,string>={
not_registered:"Tu número no está dado de alta para hablar con Capitán Rodolfo. Solicitá tu habilitación al administrador de DoingLio.",
disabled:"Tu acceso a Capitán Rodolfo está suspendido. Contactá al administrador de DoingLio para solicitar la reactivación.",
payment_expired:"Tu suscripción a Capitán Rodolfo está vencida. Regularizá el pago con el administrador de DoingLio para continuar.",
unavailable:"Capitán Rodolfo recibió tu consulta, pero su conector SQL local todavía no está vinculado a WhatsApp. Tu pregunta quedó pendiente; no voy a inventar datos de la estación.",
not_supported:"Tu consulta llegó a Capitán Rodolfo, pero todavía no tengo una operación SQL autorizada para esa pregunta. Podés consultar tanques, surtidores, despachos, stock (góndola, depósito o ambos) y recaudación por fecha y turnos. Stock, despachos por fecha y recaudación se entregan en Excel. Registré tu pregunta para ampliar las funciones, sin inventar datos."
};
async function audit(entry:any){
  const {error}=await sb.from("doinglio_wa_message_audit").upsert(entry,{onConflict:"event_key",ignoreDuplicates:true});
  if(error)throw new Error("AUDIT_WRITE_FAILED:"+error.message);
}
// A subscriber is explicitly attached to the existing installation, never made an admin.
// Pin the database at authorization time: if the installation is later switched to a
// different company, its subscriber binding must be reviewed before querying again.
async function routeForPhone(phone:string){
  const {data:binding,error}=await sb.from("doinglio_phone_installation_access").select("installation_id,database_name,instance_id").eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
  if(error||!binding?.instance_id)return {data:null,error};
  const {data:station,error:se}=await sb.from("doinglio_station_instances").select("instance_id,installation_id,database_name,station_id,station_name,listening_at").eq("instance_id",binding.instance_id).eq("installation_id",binding.installation_id).eq("database_name",binding.database_name).maybeSingle();
  return {data:station,error:se};
}
async function installationsForPhone(phone:string){
  const r=await routeForPhone(phone);
  return {data:r.data?[{database_name:r.data.database_name,station_ids:[r.data.station_id]}]:[],error:r.error};
}
function detailResponse(job:any,phone:string,messageId:string){
  const m=job.result_metadata||{};
  const base={ok:true,handled:true,allowed:true,message_id:messageId,phone};
  if(job.status==="failed")return {...base,reason:"SQL_WORKER_FAILED",response_text:job.reply_text==="Operación no permitida."?"Actualizá el conector de Capitán Rodolfo desde Núcleo → Datos para habilitar el detalle y Excel.":String(job.reply_text||"La consulta SQL falló.")};
  if(job.status!=="answered")return {...base,reason:"SQL_PROCESSING",response_text:"El detalle sigue procesándose. Escribí «resultado» en unos segundos."};
  const text=String(job.reply_text||"Consulta finalizada.");
  if(m.format!=="xlsx")return {...base,reason:"SQL_RESULT",response_text:text};
  if(!Array.isArray(m.rows)||!Array.isArray(m.columns)||m.source!=="dbo.Despachos.FECHA")return {...base,reason:"SQL_RESULT_INVALID",response_text:"El conector no devolvió el detalle completo para Excel. No voy a generar un archivo incompleto."};
  if(!m.rows.length)return {...base,reason:"SQL_RESULT",response_text:text+" No hay registros para exportar."};
  const date=String(m.fecha||"sin-fecha");
  return {...base,reason:"SQL_RESULT_XLSX",response_text:text,attachment:{type:"xlsx",file_name:"Despachos_"+date+"_estacion_"+Number(m.idEstacion)+".xlsx",sheet_name:"Despachos",columns:m.columns,rows:m.rows}};
}
function stockResponse(job:any,phone:string,messageId:string,forceExcel=false){
  const m=job.result_metadata||{};
  const base={ok:true,handled:true,allowed:true,message_id:messageId,phone};
  if(job.status==="failed")return {...base,reason:"SQL_WORKER_FAILED",response_text:job.reply_text==="Operación no permitida."?"Actualizá Capitán Rodolfo a C101 desde Núcleo → Datos para consultar stock.":String(job.reply_text||"La consulta SQL de stock falló.")};
  if(job.status!=="answered")return {...base,reason:"SQL_PROCESSING",response_text:"La consulta de stock sigue en proceso. Escribí «resultado» en unos segundos."};
  const responseText=String(job.reply_text||"Consulta de stock finalizada.");
  if(!forceExcel&&m.format!=="xlsx")return {...base,reason:"SQL_RESULT",response_text:responseText};
  if(!Array.isArray(m.rows)||!Array.isArray(m.columns)||m.source!=="dbo.PA_ESTADISSTOCKAFECHAPORDEPOSITO")return {...base,reason:"SQL_RESULT_INVALID",response_text:"El procedimiento no devolvió el detalle completo para Excel. No voy a generar un archivo incompleto."};
  if(!m.rows.length)return {...base,reason:"SQL_RESULT",response_text:responseText+" No hay registros para exportar."};
  const caption="Stock producto "+String(m.producto)+" al "+String(m.fecha)+" ("+String(m.ubicacion)+"). "+m.rows.length+" registros SQL.";
  return {...base,reason:"SQL_RESULT_XLSX",response_text:caption,attachment:{type:"xlsx",file_name:"Stock_"+String(m.producto)+"_"+String(m.fecha)+"_"+String(m.ubicacion)+".xlsx",sheet_name:"Stock",columns:m.columns,rows:m.rows}};
}
function collectionResponse(job:any,phone:string,messageId:string,forceExcel=false){
  const m=job.result_metadata||{};
  const base={ok:true,handled:true,allowed:true,message_id:messageId,phone};
  if(job.status==="failed")return {...base,reason:"SQL_WORKER_FAILED",response_text:job.reply_text==="Operación no permitida."?"Actualizá Capitán Rodolfo a C102 desde Núcleo → Datos para consultar recaudación.":String(job.reply_text||"La consulta SQL de recaudación falló.")};
  if(job.status!=="answered")return {...base,reason:"SQL_PROCESSING",response_text:"La recaudación sigue en proceso. Escribí «resultado» en unos segundos."};
  const responseText=String(job.reply_text||"Consulta de recaudación finalizada.");
  if(!forceExcel&&m.format!=="xlsx")return {...base,reason:"SQL_RESULT",response_text:responseText};
  if(!Array.isArray(m.rows)||!Array.isArray(m.columns)||m.source!=="dbo.SalCaj+MP_OrdenPago+YPF_PaymentIntention")return {...base,reason:"SQL_RESULT_INVALID",response_text:"SQL no devolvió los datos completos para Excel."};
  if(!m.rows.length)return {...base,reason:"SQL_RESULT",response_text:responseText+" No hay registros para exportar."};
  const caption="Recaudación del "+m.fechaDesde+" al "+m.fechaHasta+", turnos "+m.turnoDesde+" a "+m.turnoHasta+". "+m.rows.length+" registros SQL.";
  return {...base,reason:"SQL_RESULT_XLSX",response_text:caption,attachment:{type:"xlsx",file_name:"Recaudacion_"+m.fechaDesde+"_"+m.fechaHasta+"_turnos_"+m.turnoDesde+"_"+m.turnoHasta+".xlsx",sheet_name:"Recaudacion",columns:m.columns,rows:m.rows}};
}
Deno.serve(async(req:Request)=>{
  if(req.method!=="POST")return reply({ok:false,error:"METHOD_NOT_ALLOWED"},405);
  const token=req.headers.get("x-doinglio-gateway-key")||"";
  const {data:key,error:kerr}=await sb.rpc("doinglio_gateway_secret",{p_name:"doinglio_wa_gateway_key"});
  if(kerr||!key)return reply({ok:false,error:"GATEWAY_NOT_CONFIGURED"},503);
  if(!secure(token,String(key)))return reply({ok:false,error:"UNAUTHORIZED"},401);
  let b:any;try{b=await req.json();}catch{return reply({ok:false,error:"INVALID_JSON"},400);}
  const action=String(b.action||"authorize");
  if(action==="health")return reply({ok:true,component:"doinglio-wa-gateway",permissions:true});
  if(action==="observe"){
    const phone=digits(b.phone);
    const messageId=String(b.message_id||"").slice(0,300);
    if(!/^\d{9,15}$/.test(phone)||!messageId) return reply({ok:false,error:"OBSERVE_FIELDS_REQUIRED"},400);
    const type=String(b.message_type||"unknown").slice(0,40);
    const text=String(b.text||"").slice(0,4000);
    await audit({event_key:"general:rx:"+messageId, message_id:messageId,
      phone_e164:phone, specialist_key:null,direction:"in",stage:"received",
      content_text:text,metadata:{type,source:"whatsapp_main"}});
    return reply({ok:true,logged:true,message_id:messageId});
  }
  if(action==="outbound"||action==="outbound_general"){
    const phone=digits(b.phone);const related=String(b.related_message_id||"").slice(0,300);
    const outbound=String(b.message_id||"").slice(0,300);
    const stage=b.accepted===true?"send_accepted":"send_failed";
    if(!phone||!related)return reply({ok:false,error:"REQUIRED_FIELDS"},400);
    await audit({event_key:"tx:"+related+":"+stage,phone_e164:phone,related_message_id:related,
      message_id:outbound||null,specialist_key:action==="outbound_general"?null:"capitan-rodolfo",direction:"out",stage,
      reason:b.accepted===true?"whatsapp_api_accepted":"whatsapp_send_error",content_text:String(b.response_text||"").slice(0,8000),metadata:{workflow:"DoingLio"}});
    return reply({ok:true,stage});
  }
  if(action==="delivery"){
    const status=String(b.status||"");if(!["delivered","read","failed"].includes(status))return reply({ok:false,error:"INVALID_DELIVERY_STATUS"},400);
    const outbound=String(b.message_id||"");if(!outbound)return reply({ok:false,error:"MESSAGE_ID_REQUIRED"},400);
    await audit({event_key:"delivery:"+outbound+":"+status,phone_e164:digits(b.phone)||null,
      message_id:outbound,specialist_key:"capitan-rodolfo",direction:"out",stage:status,metadata:{source:"meta_webhook"}});
    return reply({ok:true,stage:status});
  }
  if(action!=="authorize")return reply({ok:false,error:"UNKNOWN_ACTION"},400);
  const phone=digits(b.phone);const messageId=String(b.message_id||"").slice(0,300);
  const original=String(b.text||"").slice(0,8000);
  // Aceptar errores frecuentes de tipeo y comillas, sin alterar el mensaje auditado.
  let phrase=normalize(original).replace(/\bdespcho(s)?\b/g,"despacho$1").trim().replace(/^[«»“”"\x27\s]+|[«»“”"\x27\s]+$/g,"");
  const wantsResult=/^(?:(?:dame|mostrame|mostra|ver|consulta)\s+)?(?:el\s+)?resultado(?:\s+(?:de|del)\s+(?:la\s+)?(?:consulta|despachos?|cargas?|stock|recaudacion))?(?:\s+en\s+(?:excell?|xlsx))?[\s.!?]*$/.test(phrase.trim());
  const shortStock=phrase.match(/^(?:(?:producto\s+|articulo\s+|codigo\s+)?(\d{1,10})\s+)?(?:en\s+)?(ambos|gondola|deposito|gondola\s+y\s+deposito|deposito\s+y\s+gondola)(?:\s+en\s+(excell?|xlsx|planilla|texto|resumen))?[\s.!?]*$/);
  const stockRequested=!!shortStock||/\b(?:stocks?|existencias?)\b/.test(phrase)||(/\b(?:gondola|deposito)\b/.test(phrase)&&/\b(?:producto|articulo|codigo|codart)\b/.test(phrase));
  const collectionRequested=/\brecaudacion(?:es)?\b/.test(phrase);
  const wantsCompany=!stockRequested && !collectionRequested && /\b(?:empresa|empresas)\b/.test(phrase) && !/\b(?:tanques?|despachos?|cargas?|surtidores?|mangueras?|ventas|compras|iva)\b/.test(phrase);
  const listening=/^(?:(?:dame|mostrame|listar?|ver|cuales son|que|decime|decime que)\s+)?(?:(?:las|de las)\s+)?estaciones(?:\s+(?:que\s+)?(?:estan\s+)?(?:escuchando|conectadas|activas|en linea))?[\s?.!]*$/.test(phrase.replace(/^[¿¡]/,"").trim());
  const isCaptain=listening||/(^|[^a-z])(capitan|rodolfo|tanques?|surtidores?|mangueras?|despachos?|cargas?)([^a-z]|$)/.test(phrase)||wantsResult||wantsCompany||stockRequested||collectionRequested;
  if(!isCaptain)return reply({ok:true,handled:false});
  if(!/^\d{9,15}$/.test(phone)||!messageId)return reply({ok:false,error:"MISSING_PHONE_OR_MESSAGE_ID"},400);
  await audit({event_key:"rx:"+messageId+":capitan",message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",direction:"in",stage:"received",content_text:original,metadata:{type:String(b.message_type||"unknown").slice(0,40)}});
  const {data:rows,error}=await sb.rpc("doinglio_check_phone_access",{p_phone:phone,p_specialist:"capitan-rodolfo"});
  if(error) return reply({ok:false,error:"ACCESS_CHECK_FAILED"},500);
  const a=Array.isArray(rows)?rows[0]:rows;
  const reason=a?.reason||"not_registered";
  if(!a?.allowed){
    await audit({event_key:"deny:"+messageId+":capitan",message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",direction:"system",stage:"rejected",reason});
    return reply({ok:true,handled:true,allowed:false,reason,response_text:texts[reason]||texts.not_registered,message_id:messageId,phone});
  }
  await audit({event_key:"allow:"+messageId+":capitan",message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",direction:"system",stage:"authorized",reason:"allowed"});
  const {data:assigned,error:routeError}=await routeForPhone(phone);
  if(routeError)return reply({ok:false,error:"ROUTE_LOOKUP_FAILED"},500);
  if(!assigned)return reply({ok:true,handled:true,allowed:true,reason:"COMPANY_LINK_REQUIRED",response_text:"Tu teléfono no tiene una instalación asignada.",message_id:messageId,phone});
  const routeReady=!!assigned.listening_at && Date.now()-Date.parse(assigned.listening_at)>=0 && Date.now()-Date.parse(assigned.listening_at)<150000;
  if(!wantsCompany&&!listening&&!routeReady)return reply({ok:true,handled:true,allowed:true,reason:"STATION_OFFLINE",response_text:"Tu estación "+(assigned.station_name||assigned.database_name)+" todavía no tiene conexión SQL comprobada. No consultaré otra estación.",message_id:messageId,phone});
  // Only an exact short reply can resume a pending stock clarification.
  // The prior inbound message must be the one that requested the location, same phone,
  // and less than 10 minutes old; no cross-phone or unrelated conversation state.
  if(shortStock){
    const since=new Date(Date.now()-600000).toISOString();
    const {data:last,error:le}=await sb.from("doinglio_wa_message_audit")
      .select("message_id").eq("phone_e164",phone).eq("direction","in").eq("stage","received")
      .neq("message_id",messageId).gte("created_at",since).order("created_at",{ascending:false}).limit(1);
    if(le)return reply({ok:false,error:"STOCK_CONTEXT_LOOKUP_FAILED"},500);
    let context:any=null;
    if(last?.[0]?.message_id){
      const {data:pending,error:pe}=await sb.from("doinglio_wa_message_audit")
        .select("metadata").eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo")
        .eq("message_id",last[0].message_id).eq("stage","responded").eq("reason","LOCATION_REQUIRED")
        .gte("created_at",since).limit(1);
      if(pe)return reply({ok:false,error:"STOCK_CONTEXT_LOOKUP_FAILED"},500);
      context=pending?.[0]?.metadata;
    }
    const code=shortStock[1]||String(context?.producto||"");
    if(!/^[0-9]{1,10}$/.test(code))return reply({ok:true,handled:true,allowed:true,reason:"PRODUCT_REQUIRED",response_text:"¿De qué producto? Escribí, por ejemplo, «stock 1802 en ambos».",message_id:messageId,phone});
    const same=context&&String(context.producto)===code;
    const date=same&&/^\d{4}-\d{2}-\d{2}$/.test(String(context.fecha||""))?" al "+context.fecha:"";
    const station=same&&Number.isSafeInteger(context.station)&&context.station>0?" estacion "+context.station:"";
    const asText=shortStock[3]?/^(?:texto|resumen)$/.test(shortStock[3]):same&&context.format==="text";
    phrase="stock producto "+code+" en "+shortStock[2]+date+station+(asText?" en texto":" en excel");
  }
  if(listening){
    const own=await sb.from("doinglio_core_installations").select("installation_id,station_ids").eq("admin_phone_e164",phone).eq("specialist_key","capitan-rodolfo");
    if(own.error)return reply({ok:false,error:"DIRECTORY_ERROR"},500);
    const ids=(own.data||[]).map(i=>i.installation_id);
    const records=ids.length?await sb.from("doinglio_station_instances").select("installation_id,station_id,station_name,database_name,listening_at").in("installation_id",ids).order("database_name"):{data:[],error:null};
    if(records.error)return reply({ok:false,error:"DIRECTORY_ERROR"},500);
    const lines=(records.data||[]).filter(r=>own.data?.some(i=>i.installation_id===r.installation_id&&i.station_ids.includes(r.station_id))).map(r=>{
      const age=r.listening_at?Math.floor((Date.now()-Date.parse(r.listening_at))/1000):Infinity;
      return (age>=0&&age<=150?"🟢 Escuchando":"⚪ Sin señal reciente")+" · "+(r.station_name?r.station_name+" · ":"")+r.database_name+" · estación "+r.station_id;
    });
    return reply({ok:true,handled:true,allowed:true,reason:"STATION_LIST",response_text:lines.length?"Capitán Rodolfo\n"+lines.join("\n"):"No hay estaciones vinculadas a este teléfono como administrador.",message_id:messageId,phone});
  }
  if(wantsCompany){
    const {data:access,error:ae}=await sb.from("doinglio_phone_access")
      .select("display_name,station_ids").eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
    if(ae)return reply({ok:false,error:"COMPANY_ACCESS_LOOKUP_FAILED"},500);
    const stations=Array.isArray(access?.station_ids)?access.station_ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0):[];
    const {data:installations,error:ie}=await installationsForPhone(phone);
    if(ie)return reply({ok:false,error:"COMPANY_INSTALLATION_LOOKUP_FAILED"},500);
    const linked=(installations||[]).filter(i=>i.database_name&&Array.isArray(i.station_ids)&&i.station_ids.some(n=>stations.includes(Number(n))));
    const companies=[...new Set(linked.map(i=>String(i.database_name)))];
    if(companies.length!==1)return reply({ok:true,handled:true,allowed:true,reason:"COMPANY_LINK_REQUIRED",
      response_text:companies.length>1?"Tu teléfono tiene más de una empresa vinculada. Confirmá con el administrador cuál corresponde.":"Tu teléfono está autorizado, pero todavía no tiene una empresa vinculada de manera inequívoca. Pedile al administrador que la asigne.",
      message_id:messageId,phone});
    const db=companies[0];const label=String(access?.display_name||assigned.station_name||db).trim();
    const name=String(access?.display_name||"").trim();
    await audit({event_key:"company:"+messageId+":capitan",message_id:messageId,phone_e164:phone,
      specialist_key:"capitan-rodolfo",direction:"system",stage:"responded",reason:"COMPANY_LINK_VERIFIED"});
    return reply({ok:true,handled:true,allowed:true,reason:"COMPANY_LINK_VERIFIED",
      response_text:"Hola. Soy DoingLio, tu asistente de "+label+".",station_name:label,database_name:db,station_id:assigned.station_id,connected:routeReady,message_id:messageId,phone});
  }
  if(wantsResult){
    const {data:access,error:ae}=await sb.from("doinglio_phone_access").select("station_ids")
      .eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
    if(ae)return reply({ok:false,error:"STATION_ACCESS_LOOKUP_FAILED"},500);
    const allowedStations=Array.isArray(access?.station_ids)?access.station_ids.map(Number):[];
    const since=new Date(Date.now()-600000).toISOString();
    const {data:jobs,error:je}=await sb.from("doinglio_sql_question_queue")
      .select("status,intent,reply_text,requested_at,result_metadata")
      .eq("instance_id",assigned.instance_id).eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo")
      .gte("requested_at",since).order("requested_at",{ascending:false}).limit(1);
    if(je)return reply({ok:false,error:"RESULT_LOOKUP_FAILED"},500);
    const job=jobs?.[0];
    if(!job)return reply({ok:true,handled:true,allowed:true,reason:"NO_RECENT_SQL_JOB",
      response_text:"No encuentro una consulta SQL reciente. Pedime, por ejemplo, «stock 1802 en ambos» o «despachos del 23/12/2026».",message_id:messageId,phone});
    if(!allowedStations.includes(Number(job.result_metadata?.idEstacion)))
      return reply({ok:true,handled:true,allowed:false,reason:"STATION_NOT_AUTHORIZED",
        response_text:"Esta consulta corresponde a una estación que ya no tenés habilitada.",message_id:messageId,phone});
    if(["dispatches_detail","product_stock","collection_report"].includes(job.intent)){
      const {data:installations,error:ie}=await installationsForPhone(phone);
      if(ie)return reply({ok:false,error:"COMPANY_INSTALLATION_LOOKUP_FAILED"},500);
      const companies=[...new Set((installations||[]).filter(i=>i.database_name&&Array.isArray(i.station_ids)&&i.station_ids.map(Number).includes(Number(job.result_metadata?.idEstacion))).map(i=>String(i.database_name).toLowerCase()))];
      if(companies.length!==1||companies[0]!==String(job.result_metadata?.database_name||"").toLowerCase())return reply({ok:true,handled:true,allowed:false,reason:"COMPANY_LINK_REQUIRED",response_text:"La vinculación de empresa cambió o no está confirmada. Volvé a pedir la consulta cuando esté vinculada.",message_id:messageId,phone});
    }
    if(job.intent==="dispatches_detail")return reply(detailResponse(job,phone,messageId));
    if(job.intent==="collection_report")return reply(collectionResponse(job,phone,messageId,/\b(?:excell?|xlsx|planilla)\b/.test(phrase)));
    if(job.intent==="product_stock")return reply(stockResponse(job,phone,messageId,/\b(?:excell?|xlsx|planilla)\b/.test(phrase)));
    const label=job.intent==="today_dispatches"?"despachos de "+String(job.result_metadata?.fecha||"la fecha solicitada"):
      job.intent==="latest_dispatch"?"último despacho":"circuito de la estación";
    if(job.status==="answered"&&job.reply_text)
      return reply({ok:true,handled:true,allowed:true,reason:"SQL_RESULT",
        response_text:String(job.reply_text)+" (resultado de la consulta "+new Date(job.requested_at).toLocaleString("es-AR",{timeZone:"America/Argentina/Buenos_Aires"})+")",
        message_id:messageId,phone});
    if(job.status==="failed")
      return reply({ok:true,handled:true,allowed:true,reason:"SQL_WORKER_FAILED",
        response_text:"La consulta de "+label+" falló: "+String(job.reply_text||"error sin detalle")+". Revisá Núcleo → Datos.",
        message_id:messageId,phone});
    return reply({ok:true,handled:true,allowed:true,reason:"SQL_PROCESSING",
      response_text:"La consulta de "+label+" todavía está en proceso. Pedí «resultado» nuevamente en unos segundos.",
      message_id:messageId,phone});
  }
  // Catálogo de intenciones: una frase natural selecciona una operación SQL verificada.
  const latestDispatch=/(?:\b(?:ultimo|ultima|reciente)\b.{0,45}\bdespach(?:o|os)\b|\bdespach(?:o|os)\b.{0,45}\b(?:ultimo|ultima|reciente)\b)/.test(phrase);
  const tankRequested=/(^|[^a-z])tanques?([^a-z]|$)/.test(phrase);
  const dispatchRequested=/\b(?:despachos?|cargas?)\b/.test(phrase);
  const nowArg=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Buenos_Aires",
    year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  if(collectionRequested){
    const failRequest=(reason:string,response_text:string,allowed=true)=>reply({ok:true,handled:true,allowed,reason,response_text,message_id:messageId,phone});
    const shiftMatch=phrase.match(/\bturnos?\s*(?:(?:del?|desde)\s+)?(\d{1,3})(?:\s*(?:al?|hasta|y|-)\s*(\d{1,3}))?\b/);
    if(/\bturnos?\s+(?:del?|desde)?\s*\d/.test(phrase)&&!shiftMatch)return failRequest("INVALID_SHIFT","Indicá un turno de 00 a 99 o un rango, por ejemplo «turnos 1 a 3».");
    const turnoDesde=shiftMatch?Number(shiftMatch[1]):0,turnoHasta=shiftMatch?Number(shiftMatch[2]||shiftMatch[1]):99;
    if(turnoDesde<0||turnoHasta>99||turnoDesde>turnoHasta)return failRequest("INVALID_SHIFT","Los turnos deben estar entre 00 y 99, en orden ascendente.");
    const datePhrase=shiftMatch?phrase.replace(shiftMatch[0]," "):phrase;
    const matches=[...datePhrase.matchAll(/\b(?:(20\d{2})-(\d{1,2})-(\d{1,2})|(\d{1,2})[\/-](\d{1,2})(?:[\/-](20\d{2}))?)\b/g)];
    const dates=matches.map(d=>d[1]?[d[1],d[2].padStart(2,"0"),d[3].padStart(2,"0")].join("-"):[d[6]||nowArg.slice(0,4),d[5].padStart(2,"0"),d[4].padStart(2,"0")].join("-"));
    if(dates.length>2||dates.some(x=>{const d=new Date(x+"T12:00:00Z");return !Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==x;}))return failRequest("INVALID_DATE","La fecha no es válida. Ejemplo: «recaudación del 23/12/2026».");
    if(!dates.length&&(/\b(?:mes|semana|periodo|desde|hasta|entre)\b/.test(datePhrase)||/\d{1,2}[\/-]\d/.test(datePhrase)))return failRequest("DATE_REQUIRED","Indicá la fecha o dos fechas, por ejemplo «recaudación del 01/12/2026 al 23/12/2026».");
    if(dates.length===1&&/\b(?:desde|hasta|entre)\b/.test(datePhrase))return failRequest("DATE_REQUIRED","Indicá las dos fechas del período.");
    const yesterday=new Date(nowArg+"T12:00:00Z");yesterday.setUTCDate(yesterday.getUTCDate()-1);
    const fechaDesde=dates[0]||(/\bayer\b/.test(datePhrase)?yesterday.toISOString().slice(0,10):nowArg),fechaHasta=dates[1]||fechaDesde;
    if(fechaDesde>fechaHasta||(Date.parse(fechaHasta)-Date.parse(fechaDesde))/86400000>30)return failRequest("INVALID_DATE","El rango debe estar en orden ascendente y abarcar hasta 31 días.");
    const station=phrase.match(/\bestacion(?:es)?\s*(?:numero|nro\.?|#)?\s*(\d+)\b/);
    if(station&&Number(station[1])!==1)return failRequest("STATION_REQUIRED","Por ahora la recaudación está habilitada solamente para la estación 1.",false);
    const {data:access,error:ae}=await sb.from("doinglio_phone_access").select("station_ids").eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
    if(ae)return reply({ok:false,error:"STATION_ACCESS_LOOKUP_FAILED"},500);
    if(!Array.isArray(access?.station_ids)||!access.station_ids.map(Number).includes(1))return failRequest("STATION_REQUIRED","No tenés autorización para la estación 1.",false);
    const {data:installations,error:ie}=await installationsForPhone(phone);
    if(ie)return reply({ok:false,error:"COMPANY_INSTALLATION_LOOKUP_FAILED"},500);
    const companies=[...new Set((installations||[]).filter(i=>i.database_name&&Array.isArray(i.station_ids)&&i.station_ids.map(Number).includes(1)).map(i=>String(i.database_name)))];
    if(companies.length!==1)return failRequest("COMPANY_LINK_REQUIRED","No hay una empresa vinculada inequívocamente para la estación 1.",false);
    const format=/\b(?:texto|resumen)\b/.test(phrase)?"text":"xlsx";
    const metadata={idEstacion:1,fechaDesde,fechaHasta,turnoDesde,turnoHasta,database_name:companies[0],format,source:"whatsapp"};
    const {error:qerr}=await sb.from("doinglio_sql_question_queue").upsert({wa_message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",question:original,intent:"collection_report",result_metadata:metadata},{onConflict:"wa_message_id,specialist_key",ignoreDuplicates:true});
    if(qerr)return reply({ok:false,error:"QUEUE_FAILED"},500);
    await audit({event_key:"queue:"+messageId+":capitan",message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",direction:"system",stage:"enqueued",reason:"collection_report"});
    const deadline=Date.now()+23500;
    do {
      const {data:job,error:je}=await sb.from("doinglio_sql_question_queue").select("status,intent,reply_text,result_metadata").eq("wa_message_id",messageId).eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").eq("instance_id",assigned.instance_id).maybeSingle();
      if(je)return reply({ok:false,error:"RESULT_LOOKUP_FAILED"},500);
      if(job?.intent==="collection_report"&&["answered","failed"].includes(job.status))return reply(collectionResponse(job,phone,messageId));
      if(Date.now()>=deadline)break;
      await new Promise(resolve=>setTimeout(resolve,1500));
    }while(Date.now()<deadline);
    return failRequest("SQL_PROCESSING","La consulta de recaudación sigue en proceso. Escribí «resultado» en unos segundos.");
  }
  const explicitISO=phrase.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  const localDMY=phrase.match(/\b(\d{1,2})[\/-](\d{1,2})(?:[\/-](20\d{2}))?\b/);
  let requestedDate:string|null=null;
  if(explicitISO) requestedDate=[explicitISO[1],explicitISO[2].padStart(2,"0"),explicitISO[3].padStart(2,"0")].join("-");
  else if(localDMY) requestedDate=[localDMY[3]||nowArg.slice(0,4),localDMY[2].padStart(2,"0"),localDMY[1].padStart(2,"0")].join("-");
  else if(/\b(?:hoy|actual)\b/.test(phrase)) requestedDate=nowArg;
  else if(/\bayer\b/.test(phrase)){
    const yesterday=new Date(nowArg+"T12:00:00Z");yesterday.setUTCDate(yesterday.getUTCDate()-1);
    requestedDate=yesterday.toISOString().slice(0,10);
  }
  if(requestedDate){
    const dt=new Date(requestedDate+"T12:00:00Z");
    if(!Number.isFinite(dt.getTime())||dt.toISOString().slice(0,10)!==requestedDate)
      return reply({ok:true,handled:true,allowed:true,reason:"INVALID_DATE",
        response_text:stockRequested?"La fecha no es válida. Escribí, por ejemplo, stock producto 2902 en góndola al 23/12/2026.":"La fecha no es válida. Escribí, por ejemplo, despachos del 27/09/2026.",message_id:messageId,phone});
  }
  // Stock de un producto: CODART numerico, fecha y ubicacion fija.
  if(stockRequested){
    const withoutDate=phrase.replace(/\b20\d{2}-\d{1,2}-\d{1,2}\b/g," ").replace(/\b\d{1,2}[\/-]\d{1,2}(?:[\/-]20\d{2})?\b/g," ").replace(/\bestacion(?:es)?\s*(?:numero|nro\.?|#)?\s*\d+\b/g," ");
    const explicit=withoutDate.match(/\b(?:producto|articulo|codigo|codart|cod)\s*(?:numero|nro\.?|#|:)?\s*(\d{1,10})\b/);
    const nums=withoutDate.match(/\b\d+\b/g)||[];
    const producto=explicit?explicit[1]:nums.length===1?nums[0]:"";
    if(!/^[0-9]{1,10}$/.test(producto))
      return reply({ok:true,handled:true,allowed:true,reason:"PRODUCT_REQUIRED",response_text:"Indicame el código numérico del artículo, por ejemplo «stock producto 2902 en góndola al 23/12/2026».",message_id:messageId,phone});
    const wantsG=/\bgondolas?\b/.test(phrase),wantsD=/\bdepositos?\b/.test(phrase);
    const ubicacion=(wantsG&&wantsD)||/\bambos\b/.test(phrase)?"ambos":wantsG?"gondola":wantsD?"deposito":"";
    if(!ubicacion){
      const match=phrase.match(/\bestacion(?:es)?\s*(?:numero|nro\.?|#)?\s*(\d+)\b/);
      await audit({event_key:"stock:location:"+messageId,phone_e164:phone,message_id:messageId,specialist_key:"capitan-rodolfo",direction:"system",stage:"responded",reason:"LOCATION_REQUIRED",metadata:{producto,fecha:requestedDate||nowArg,format:/\b(?:texto|resumen)\b/.test(phrase)?"text":"xlsx",station:match?Number(match[1]):null}});
      return reply({ok:true,handled:true,allowed:true,reason:"LOCATION_REQUIRED",response_text:"¿Querés stock del producto "+producto+" en góndola, depósito o ambos? Respondé solo la ubicación.",message_id:messageId,phone});
    }
    const fecha=requestedDate||nowArg;
    const format=/\b(?:texto|resumen)\b/.test(phrase)?"text":"xlsx";
    const {data:access,error:ae}=await sb.from("doinglio_phone_access").select("station_ids").eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
    if(ae)return reply({ok:false,error:"STATION_ACCESS_LOOKUP_FAILED"},500);
    const stations=Array.isArray(access?.station_ids)?access.station_ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0):[];
    const match=phrase.match(/\bestacion(?:es)?\s*(?:numero|nro\.?|#)?\s*(\d+)\b/);
    const selected=match?Number(match[1]):stations.length===1?stations[0]:null;
    if(selected===null||!stations.includes(selected))return reply({ok:true,handled:true,allowed:false,reason:"STATION_REQUIRED",response_text:"Indicame una estación habilitada: "+stations.join(", ")+".",message_id:messageId,phone});
    const {data:installations,error:ie}=await installationsForPhone(phone);
    if(ie)return reply({ok:false,error:"COMPANY_INSTALLATION_LOOKUP_FAILED"},500);
    const companies=[...new Set((installations||[]).filter(i=>i.database_name&&Array.isArray(i.station_ids)&&i.station_ids.map(Number).includes(selected)).map(i=>String(i.database_name)))];
    if(companies.length!==1)return reply({ok:true,handled:true,allowed:true,reason:"COMPANY_LINK_REQUIRED",response_text:"No hay una empresa vinculada inequívocamente para esta estación.",message_id:messageId,phone});
    const metadata={idEstacion:selected,fecha,producto,ubicacion,database_name:companies[0],format,source:"whatsapp"};
    const {error:qerr}=await sb.from("doinglio_sql_question_queue").upsert({wa_message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",question:original,intent:"product_stock",result_metadata:metadata},{onConflict:"wa_message_id,specialist_key",ignoreDuplicates:true});
    if(qerr)return reply({ok:false,error:"QUEUE_FAILED"},500);
    await audit({event_key:"queue:"+messageId+":capitan",message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",direction:"system",stage:"enqueued",reason:"product_stock"});
    const deadline=Date.now()+23500;
    do {
      const {data:job,error:je}=await sb.from("doinglio_sql_question_queue").select("status,intent,reply_text,result_metadata").eq("wa_message_id",messageId).eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").eq("instance_id",assigned.instance_id).maybeSingle();
      if(je)return reply({ok:false,error:"RESULT_LOOKUP_FAILED"},500);
      if(job?.intent==="product_stock"&&["answered","failed"].includes(job.status))return reply(stockResponse(job,phone,messageId));
      if(Date.now()>=deadline)break;
      await new Promise(resolve=>setTimeout(resolve,1500));
    }while(Date.now()<deadline);
    return reply({ok:true,handled:true,allowed:true,reason:"SQL_PROCESSING",response_text:"Stock del artículo "+producto+" al "+fecha+" en "+ubicacion+": sigue en proceso. Escribí «resultado» para ver los datos SQL.",message_id:messageId,phone});
  }
  // Explicit quantity / Excel: exact FECHA predicate and ID_DESPACHO ASC, no free-form SQL.
  const qtyMatch=phrase.match(/\b(\d+)\s+(?:primeros?\s+)?(?:despachos?|cargas?)\b/);
  const explicitExcel=/\b(?:excell?|xlsx|planilla)\b/.test(phrase);
  const explicitText=/\b(?:resumen|texto)\b/.test(phrase);
  const excel=explicitExcel||(!explicitText&&!latestDispatch&&(!!qtyMatch||!!requestedDate));
  if(dispatchRequested&&(qtyMatch||excel)){
    const cantidad=qtyMatch?Number(qtyMatch[1]):10;
    if(!Number.isSafeInteger(cantidad)||cantidad<1||cantidad>100)
      return reply({ok:true,handled:true,allowed:true,reason:"INVALID_QUANTITY",response_text:"Pedime entre 1 y 100 despachos por consulta.",message_id:messageId,phone});
    if(!requestedDate&&!qtyMatch)
      return reply({ok:true,handled:true,allowed:true,reason:"DATE_REQUIRED",response_text:"Indicame una fecha o una cantidad, por ejemplo «10 despachos del 23/12/2026 en Excel».",message_id:messageId,phone});
    if(/\bultimos?\b/.test(phrase))
      return reply({ok:true,handled:true,allowed:true,reason:"ORDER_REQUIRED",response_text:"El detalle configurado devuelve los primeros despachos ordenados por ID_DESPACHO ascendente. Pedime «10 despachos» si querés ese orden.",message_id:messageId,phone});
    const {data:access,error:ae}=await sb.from("doinglio_phone_access").select("station_ids").eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
    if(ae)return reply({ok:false,error:"STATION_ACCESS_LOOKUP_FAILED"},500);
    const stations=Array.isArray(access?.station_ids)?access.station_ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0):[];
    const match=phrase.match(/\bestacion(?:es)?\s*(?:numero|nro\.?|#)?\s*(\d+)\b/);
    const selected=match?Number(match[1]):stations.length===1?stations[0]:null;
    if(selected===null||!stations.includes(selected))return reply({ok:true,handled:true,allowed:false,reason:"STATION_REQUIRED",response_text:"Indicame una estación habilitada: "+stations.join(", ")+".",message_id:messageId,phone});
    const {data:installations,error:ie}=await installationsForPhone(phone);
    if(ie)return reply({ok:false,error:"COMPANY_INSTALLATION_LOOKUP_FAILED"},500);
    const companies=[...new Set((installations||[]).filter(i=>i.database_name&&Array.isArray(i.station_ids)&&i.station_ids.map(Number).includes(selected)).map(i=>String(i.database_name)))];
    if(companies.length!==1)return reply({ok:true,handled:true,allowed:true,reason:"COMPANY_LINK_REQUIRED",response_text:"No hay una empresa vinculada inequívocamente para esta estación.",message_id:messageId,phone});
    const format=excel?"xlsx":"text";
    const metadata={idEstacion:selected,fecha:requestedDate||"",cantidad,database_name:companies[0],format,source:"whatsapp"};
    const {error:qerr}=await sb.from("doinglio_sql_question_queue").upsert({wa_message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",question:original,intent:"dispatches_detail",result_metadata:metadata},{onConflict:"wa_message_id,specialist_key",ignoreDuplicates:true});
    if(qerr)return reply({ok:false,error:"QUEUE_FAILED"},500);
    await audit({event_key:"queue:"+messageId+":capitan",message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",direction:"system",stage:"enqueued",reason:"dispatches_detail"});
    // Wait briefly for this exact authorized job; if SQL is slow, result can be retrieved later.
    const deadline=Date.now()+23500;
    do {
      const {data:job,error:je}=await sb.from("doinglio_sql_question_queue").select("status,intent,reply_text,result_metadata").eq("wa_message_id",messageId).eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").eq("instance_id",assigned.instance_id).maybeSingle();
      if(je)return reply({ok:false,error:"RESULT_LOOKUP_FAILED"},500);
      if(job?.intent==="dispatches_detail"&&["answered","failed"].includes(job.status))return reply(detailResponse(job,phone,messageId));
      if(Date.now()>=deadline)break;
      await new Promise(resolve=>setTimeout(resolve,1500));
    }while(Date.now()<deadline);
    return reply({ok:true,handled:true,allowed:true,reason:"SQL_PROCESSING",response_text:"Consulta de "+cantidad+" despachos en proceso. Escribí «resultado» en unos segundos"+(excel?" para recibir el Excel.":"."),message_id:messageId,phone});
  }
  const dailyRequested=dispatchRequested&&(!!requestedDate||!latestDispatch);
  if(dispatchRequested&&!latestDispatch&&!requestedDate)
    return reply({ok:true,handled:true,allowed:true,reason:"DATE_REQUIRED",
      response_text:"¿De qué fecha querés los despachos? Escribí «despachos de hoy», «despachos de ayer» o «despachos del 27/09/2026».",
      message_id:messageId,phone});
  if(latestDispatch||tankRequested||dailyRequested){
    const intent=dailyRequested?"today_dispatches":latestDispatch?"latest_dispatch":"station_circuit";
    const subject=dailyRequested?"los despachos del "+requestedDate:latestDispatch?"el último despacho":"los tanques";
    const {data:access,error:accessError}=await sb.from("doinglio_phone_access")
      .select("station_ids").eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").maybeSingle();
    if(accessError)return reply({ok:false,error:"STATION_ACCESS_LOOKUP_FAILED"},500);
    const stations=Array.isArray(access?.station_ids)
      ? access.station_ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0):[];
    if(!stations.length)return reply({ok:true,handled:true,allowed:true,reason:"STATION_NOT_LINKED",
      response_text:"Tu teléfono está autorizado para Capitán Rodolfo, pero todavía no tiene asignadas las estaciones de tu base SQL. No ejecuté ninguna consulta.",message_id:messageId,phone});
    const match=phrase.match(/\bestacion(?:es)?\s*(?:numero|nro\.?|#)?\s*(\d+)\b/);
    const selected=match?Number(match[1]):(stations.length===1?stations[0]:null);
    if(selected===null)return reply({ok:true,handled:true,allowed:true,reason:"STATION_REQUIRED",
      response_text:"¿De qué estación querés consultar "+subject+"? Tenés habilitadas: "+stations.join(", ")+". Escribí, por ejemplo, "+subject+" de la estación "+stations[0]+".",message_id:messageId,phone});
    if(!stations.includes(selected))return reply({ok:true,handled:true,allowed:false,reason:"STATION_NOT_AUTHORIZED",
      response_text:"Tu teléfono no tiene habilitada esa estación para Capitán Rodolfo.",message_id:messageId,phone});
    // La fecha forma parte de la clave de consulta. Resultados diarios se refrescan en cada pregunta nueva,
    // salvo si se repite durante 15 segundos para recoger el resultado del job anterior.
    const since=new Date(Date.now()-(/(?:actualiza|refresca|consulta nueva)/.test(phrase)?0:90000)).toISOString();
    const relevantMeta=dailyRequested?{idEstacion:selected,fecha:requestedDate}:{idEstacion:selected};
    const recent=await sb.from("doinglio_sql_question_queue").select("id,status,reply_text,requested_at")
      .eq("instance_id",assigned.instance_id).eq("phone_e164",phone).eq("specialist_key","capitan-rodolfo").eq("intent",intent)
      .contains("result_metadata",relevantMeta).gte("requested_at",since)
      .order("requested_at",{ascending:false}).limit(1);
    if(recent.error)return reply({ok:false,error:"RECENT_QUERY_FAILED"},500);
    const previous=recent.data?.[0];
    if(previous?.status==="answered"&&previous.reply_text&&intent==="station_circuit")return reply({ok:true,handled:true,allowed:true,reason:"SQL_RESULT",
      response_text:String(previous.reply_text)+" (consulta reciente)",message_id:messageId,phone});
    if(previous?.status==="failed")return reply({ok:true,handled:true,allowed:true,reason:"SQL_WORKER_FAILED",
      response_text:previous.reply_text==="Operación no permitida."
        ?"El servicio SQL de tu PC recibió la pregunta pero todavía ejecuta una versión anterior que no admite esta operación. Actualizá el conector desde Núcleo → Datos; no voy a mostrar datos viejos."
        :"La consulta llegó al servicio SQL, pero falló: "+String(previous.reply_text||"sin detalle")+". Revisá Núcleo → Datos antes de repetirla.",
      message_id:messageId,phone});
    if(previous?.status==="pending"||previous?.status==="claimed")return reply({ok:true,handled:true,allowed:true,reason:"SQL_PROCESSING",
      response_text:"La consulta de "+subject+" de la estación "+selected+" sigue procesándose. Escribí «resultado» en unos segundos para consultar el estado.",message_id:messageId,phone});
    const {error:qerr}=await sb.from("doinglio_sql_question_queue").upsert({
      wa_message_id:messageId,phone_e164:phone,specialist_key:"capitan-rodolfo",question:original,
      intent,result_metadata:{idEstacion:selected,source:"whatsapp",...(dailyRequested?{fecha:requestedDate}:{})}
    },{onConflict:"wa_message_id,specialist_key",ignoreDuplicates:true});
    if(qerr)return reply({ok:false,error:"QUEUE_FAILED"},500);
    await audit({event_key:"queue:"+messageId+":capitan",message_id:messageId,phone_e164:phone,
      specialist_key:"capitan-rodolfo",direction:"system",stage:"enqueued",reason:intent});
    return reply({ok:true,handled:true,allowed:true,reason:"SQL_QUEUED",
      response_text:"Recibí tu consulta sobre "+subject+" de la estación "+selected+". Ya está en la cola del conector local. Escribí «resultado» en unos segundos para ver los datos obtenidos de SQL Server.",message_id:messageId,phone});
  }
  return reply({ok:true,handled:true,allowed:true,reason:"unsupported_intent",response_text:texts.not_supported,message_id:messageId,phone});
});
