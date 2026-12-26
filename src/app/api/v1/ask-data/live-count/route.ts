import { NextResponse } from "next/server";
import { HttpError, requireUser } from "@/lib/auth";
import { readLiveConfig, parseLiveRequest, LiveCountError, hasExplicitLiveSession } from "@/lib/ask-data-live-policy";
import { reviewLiveCount, runLiveCount } from "@/lib/ask-data-live-service";

export const dynamic="force-dynamic";
export const maxDuration=25;
const headers={"Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff"};
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
async function smallJson(req:Request):Promise<unknown> {
  if(!req.body) throw new LiveCountError(400,"invalid_request","JSON request required.");
  const reader=req.body.getReader();
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let length=0,value="";
  try {
    for(;;) {
      const part=await reader.read();
      if(part.done)break;
      length+=part.value.byteLength;
      if(length>4096){await reader.cancel();throw new Error("too large");}
      value+=decoder.decode(part.value,{stream:true});
    }
    value+=decoder.decode();
    return JSON.parse(value);
  } catch {throw new LiveCountError(400,"invalid_request","A valid JSON request of at most 4 KiB is required.");}
  finally{reader.releaseLock();}
}

export async function POST(req:Request) {
  try {
    const config=readLiveConfig();
    if(!config) throw new LiveCountError(403,"disabled","Live counts are disabled. Captured schema and synthetic practice remain available.");
    // Cookies alone are not sufficient for this side-effecting operation,
    // especially in preview contexts where session cookies are SameSite=None.
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")??"")||
      !hasExplicitLiveSession(req.headers))
      throw new LiveCountError(403,"explicit_session","A signed-in session and explicit JSON request are required.");
    const user=await requireUser();
    const body=parseLiveRequest(await smallJson(req));
    if(user.email==="demo@dbarchitect.local") throw new LiveCountError(403,"demo","Live counts are unavailable in the demo.");
    const result=body.action==="review"?await reviewLiveCount(config,body.scope,user):await runLiveCount(config,body.token,user,req.signal);
    return reply(result);
  } catch(e) {
    if(e instanceof LiveCountError) return reply({error:e.message,code:e.code},e.status);
    if(e instanceof HttpError&&e.status===401)return reply({error:"Sign in to continue",code:"unauthorized"},401);
    // Never surface or log driver errors, SQL, credentials, tokens or values.
    return reply({error:"The live count could not be completed.",code:"unavailable"},503);
  }
}
