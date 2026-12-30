import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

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
Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return fail("POST_REQUIRED",405);
  if (!workerToken || !serviceKey) return fail("NOT_CONFIGURED",503);
  if (!await equals(req.headers.get("x-doinglio-token") || "",workerToken)) return fail("UNAUTHORIZED",401);
  const body = await req.json().catch(()=>null);
  if(!body) return fail("INVALID_JSON");
  const result = (state:string) => json({ok:true,state});
  if(!body.installation_id) return result("NO_ID");
  if(!validUuid(body.installation_id)) return result("INVALID_ID");
  const specialist="capitan-rodolfo";
  const {data:i,error:ie}=await db.from("doinglio_core_installations")
    .select("admin_phone_e164,database_name,station_ids")
    .eq("installation_id",body.installation_id).eq("specialist_key",specialist).maybeSingle();
  if(ie) return fail("LOOKUP_FAILED",502);
  if(!i) return result("NOT_FOUND");
  if(!body.database_name || String(i.database_name).trim().toLowerCase()!==String(body.database_name).trim().toLowerCase()) return result("DATABASE_MISMATCH");
  const {data:a,error:ae}=await db.from("doinglio_phone_access")
    .select("enabled,payment_exempt,paid_until,access_role,station_ids")
    .eq("phone_e164",i.admin_phone_e164).eq("specialist_key",specialist).maybeSingle();
  if(ae) return fail("ACCESS_LOOKUP_FAILED",502);
  if(!a || !["admin","owner"].includes(a.access_role) || !a.enabled) return result("ADMIN_DENIED");
  if(!a.payment_exempt && !(a.paid_until && Date.parse(a.paid_until)>Date.now())) return result("ACCESS_EXPIRED");
  const ids=(i.station_ids||[]).map(Number).filter((n:number)=>Number.isSafeInteger(n)&&n>0&&hasAccess(a,n));
  if(!ids.length) return result("NO_ACCESS");
  return json({ok:true,state:"LINKED",database:i.database_name,station_ids:ids,phone_last3:String(i.admin_phone_e164).slice(-3)});
});
