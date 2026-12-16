import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as pause } from "node:timers/promises";

const base = "https://prodapi.prov.ae/v2";
const resource = base + "/mcp/listings";
const local = "http://127.0.0.1:45872";
const redirect = local + "/oauth/callback";
const scope = "mcp:listings";
const random = () => randomBytes(32).toString("base64url");

async function post(url: string, headers: Record<string,string>, body: string) {
  const res = await fetch(url, {method:"POST",body,headers,redirect:"error",signal:AbortSignal.timeout(35000)});
  if (!res.ok) throw new Error("PROV HTTP " + res.status);
  return res;
}

// A one-shot public client. The code verifier and access token stay in memory.
async function authorize(): Promise<string> {
  const registration = await post(base + "/mcp-oauth/register", {"Content-Type":"application/json"},
    JSON.stringify({client_name:"EstateSwarm Listings",redirect_uris:[redirect],scope,
      grant_types:["authorization_code"],response_types:["code"],token_endpoint_auth_method:"none"}));
  const {client_id} = await registration.json() as {client_id?: string};
  if (!client_id) throw new Error("Registration failed");
  const state = random(), verifier = random();
  const params = new URLSearchParams({client_id,redirect_uri:redirect,scope,state,response_type:"code",
    code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256",resource});
  return new Promise((resolve,reject) => {
    let used = false;
    const server = createServer(async (req,res) => {
      res.setHeader("Cache-Control","no-store");
      res.setHeader("Referrer-Policy","no-referrer");
      res.setHeader("Content-Type","text/plain; charset=utf-8");
      if (used || req.method !== "GET" || req.headers.host !== new URL(local).host || !req.url?.startsWith("/")) {
        res.writeHead(403).end(); return;
      }
      const url = new URL(local + req.url);
      if (url.pathname === "/connect") {
        res.writeHead(302,{Location:base + "/oidc/authorize?" + params}).end(); return;
      }
      const code = url.searchParams.get("code"), issuer = url.searchParams.get("iss");
      if (!code || url.pathname !== "/oauth/callback" || url.searchParams.get("state") !== state || (issuer && issuer !== base)) {
        res.writeHead(400).end("Sign-in incomplete. Reopen the connection link to retry."); return;
      }
      used = true;
      clearTimeout(timeout);
      server.close();
      try {
        const token = await post(base + "/oidc/token", {"Content-Type":"application/x-www-form-urlencoded"},
          new URLSearchParams({grant_type:"authorization_code",client_id,redirect_uri:redirect,code,code_verifier:verifier,resource}).toString());
        const data = await token.json() as {access_token?:string};
        if (!data.access_token) throw new Error();
        res.end("Connected. You can close this tab and check the synchronization in your terminal.");
        resolve(data.access_token);
      } catch {
        res.writeHead(400).end("Authorization failed. Restart the refresh to try again.");
        reject(new Error("PROV authorization failed"));
      }
    });
    const timeout = setTimeout(() => {
      server.close();
      reject(new Error("PROV authorization expired"));
    }, 600_000);
    server.once("error", (err) => {clearTimeout(timeout); reject(err);});
    server.listen(45872,"127.0.0.1",() => console.log("Connect your PROV account at " + local + "/connect"));
  });
}

type Page = {meta:{offset:number;total:number};data:Record<string,unknown>[]};

// Keep only the pricing and area fields used by search. A changing count,
// missing page, duplicate reference or unexpected status invalidates the scan.
export async function scanApproved(read: (offset:number) => Promise<Page>) {
  const rows: unknown[][] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  do {
    const page = await read(rows.length);
    total ??= page.meta.total;
    if (!Number.isSafeInteger(total) || total <= 0 || page.meta.offset !== rows.length ||
        page.meta.total !== total || !Array.isArray(page.data) || page.data.length !== Math.min(100,total-rows.length))
      throw new Error("Incomplete PROV scan");
    for (const r of page.data) {
      const ref = String(r.referenceNo ?? "").trim();
      if (r.propertyStatusName !== "Approved" || !ref || seen.has(ref)) throw new Error("Invalid PROV page");
      seen.add(ref);
      rows.push([ref, r.propertyStatusName,r.offeringTypeName,r.propertyTypeName,String(r.bedroomName ?? ""),
        r.community,r.city,Number(r.price),r.currencyCode ?? "",Number(r.size),r.rentFrequencyName,"","",r.priceOnApplication === true,r.subCommunity]);
    }
  } while (rows.length < total);
  return {rows,total};
}

export async function fetchApproved() {
  const token = await authorize();
  const headers:Record<string,string> = {"Content-Type":"application/json",Accept:"application/json, text/event-stream",
    Authorization:"Bearer " + token,"MCP-Protocol-Version":"2025-06-18"};
  let seq = 0;
  async function rpc(method:string,params:object) {
    const notify = method === "notifications/initialized";
    const res = await post(resource,headers,JSON.stringify({jsonrpc:"2.0",method,params,...(notify ? {} : {id:++seq})}));
    const session = res.headers.get("mcp-session-id");
    if (session) headers["Mcp-Session-Id"] = session;
    if (notify) return;
    const body = (await res.text()).trim();
    const event = body.startsWith("{") ? JSON.parse(body) :
      body.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((msg) => msg.id === seq);
    if (!event || event.id !== seq || event.error || event.result?.isError) throw new Error("PROV request failed");
    return event.result;
  }
  const hello = await rpc("initialize",{protocolVersion:headers["MCP-Protocol-Version"],
    clientInfo:{name:"EstateSwarm Listings",version:"1.0"},capabilities:{}});
  headers["MCP-Protocol-Version"] = hello.protocolVersion;
  await rpc("notifications/initialized",{});
  return scanApproved(async (offset) => {
    if (offset) await pause(350);
    const result = await rpc("tools/call",{name:"listing_search",arguments:{
      includeAllStatuses:false,limit:100,offset,sort:"createdAt",order:"asc",
    }});
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  });
}
