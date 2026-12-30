// Production-app admission regression. All accounts, actions and data are
// fictional; the app owns a disposable loopback metadata database only.
// REQUEST_ADMISSION_PG_ROOT=/path/to/local/postgres CHROMIUM_EXECUTABLE=/path/to/chromium node e2e/request-admission.e2e.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { Client } from "pg";
import { chromium } from "playwright";

const pgRoot=process.env.REQUEST_ADMISSION_PG_ROOT;
assert.ok(pgRoot&&existsSync(path.join(pgRoot,"bin","initdb"))&&existsSync(path.join(pgRoot,"bin","pg_ctl")),"Use a local PostgreSQL installation, not an existing database");
assert.ok(existsSync(".next/BUILD_ID"),"Run the production build first");
const dir=await fs.mkdtemp(path.join(os.tmpdir(),"dba-request-admission-fixture-"));
await fs.chmod(dir,0o700);
const password=()=>randomBytes(24).toString("base64url"),dbPass=password(),ownerPass=password(),secret=password()+password();
const email="admission-owner@fixture.test";
const childEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:dir,LANG:"C.UTF-8",LC_ALL:"C.UTF-8",LD_LIBRARY_PATH:path.join(pgRoot,"lib")};
const pg=(bin,args)=>execFileSync(path.join(pgRoot,"bin",bin),args,{env:childEnv,stdio:"ignore"});
async function freePort(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
const pgPort=await freePort();let appPort=await freePort();while(appPort===pgPort)appPort=await freePort();
const base="http://127.0.0.1:"+appPort,appUrl="postgresql://fixture_admin:"+dbPass+"@127.0.0.1:"+pgPort+"/postgres";
let browser=null,app=null,admin=null,started=false,log=null,other=null;
const data=path.join(dir,"data"),logFile=path.join(dir,"app.log");
async function api(route,body,headers={},status=200,method="POST"){
  const r=await fetch(base+"/api/v1/"+route,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
  const out=await r.json();assert.equal(r.status,status,method+" "+route+" unexpected status "+r.status);return out;
}
const json={"content-type":"application/json"};
const authorization=token=>({authorization:"Bearer "+token});
const count=async()=>Number((await admin.query("select count(*) as n from projects")).rows[0].n);
const authBody={action:"login",email,password:ownerPass};
try{
 const pw=path.join(dir,"password");await fs.writeFile(pw,dbPass,{mode:0o600});
 const share=path.join(pgRoot,"share","postgresql");
 pg("initdb",["-D",data,...(existsSync(share)?["-L",share]:[]),"-U","fixture_admin","--auth-local=trust","--auth-host=scram-sha-256","--pwfile="+pw,"--no-locale","--encoding=UTF8"]);
 pg("pg_ctl",["-D",data,"-l",path.join(dir,"pg.log"),"-o","-h 127.0.0.1 -p "+pgPort+" -c unix_socket_directories=''","start"]);started=true;
 admin=new Client({host:"127.0.0.1",port:pgPort,user:"fixture_admin",password:dbPass,database:"postgres",ssl:false});await admin.connect();
 log=createWriteStream(logFile,{flags:"a",mode:0o600});
 app=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(appPort)],{
   env:{PATH:childEnv.PATH,HOME:dir,LANG:"C.UTF-8",NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",DATABASE_URL:appUrl,DB_ARCHITECT_SECRET:secret},stdio:["ignore","pipe","pipe"]
 });
 app.stdout.pipe(log,{end:false});app.stderr.pipe(log,{end:false});
 let ready=false;for(let i=0;i<100;i++){if(app.exitCode!==null)throw Error("Synthetic app exited");try{if((await fetch(base)).ok){ready=true;break;}}catch{/* boot */}await new Promise(r=>setTimeout(r,300));}
 assert.equal(ready,true);
 // The production matcher must refuse the request before auth bootstrap.
 const schemaState=async()=>(await admin.query("select to_regclass('public.users') as relation")).rows[0].relation;
 const beforeSchema=await schemaState();
 await api("auth",{action:"demo"},{"content-type":"text/plain"},415);
 assert.equal(await schemaState(),beforeSchema);
 const owner=await api("auth",{action:"signup",email,name:"Synthetic Admission Owner",password:ownerPass,workspace:"Disposable admission fixture"},json,201);
 const token=owner.token,cookie="dba_session="+token,fake=randomBytes(32).toString("base64url");
 assert.equal(typeof token,"string");assert.equal(token.length,43);
 const firstCount=await count();
 await api("projects",{name:"Synthetic native project"},{...json,...authorization(token)},201);
 assert.equal(await count(),firstCount+1);
 const stable=await count();
 const foreign={origin:"https://other.fixture.invalid","sec-fetch-site":"cross-site"};
 await api("projects",{name:"Synthetic rejected fixture"},{...json,cookie},403);
 await api("projects",{name:"Synthetic rejected fixture"},{"content-type":"text/plain",cookie,...foreign},415);
 await api("projects",{name:"Synthetic rejected fixture"},{...json,cookie,...foreign},403);
 // An explicit token-shaped value must be authenticated by the real handler;
 // it may never silently authenticate using the valid ambient session.
 await api("projects",{name:"Synthetic rejected fixture"},{...json,cookie,...foreign,...authorization(fake)},401);
 await api("projects",{name:"Synthetic rejected fixture"},{...json,cookie,...foreign,...authorization(token),"x-dba-session":fake},401);
 assert.equal(await count(),stable);
 await api("auth",{action:"logout"},{...json,cookie,...foreign,...authorization(fake)},403);
 await api("auth",{action:"demo"},{...json,...foreign,...authorization(fake)},403);
 await api("auth",{action:"logout"},{...json,cookie,...authorization(fake)},403);
 assert.equal((await api("auth",undefined,authorization(token),200,"GET")).user.email,email);
 // A legitimate native sign-in and sign-out use JSON and no ambient cookie.
 const signed=await api("auth",authBody,json);
 await api("auth",{action:"logout"},{...json,...authorization(signed.token)});
 assert.equal((await api("auth",undefined,authorization(signed.token),200,"GET")).user,null);
 const demo=await api("auth",{action:"demo"},json);
 assert.equal(demo.demo,true);
 // Same-origin logout selects only the explicit session, not another bearer
 // or ambient cookie. The original owner and independent demo stay signed in.
 const selected=await api("auth",authBody,json);
 assert.equal(new Set([token,selected.token,demo.token]).size,3);
 await api("auth",{action:"logout"},{...json,origin:base,"sec-fetch-site":"same-origin",cookie,...authorization(demo.token),"x-dba-session":selected.token});
 assert.equal((await api("auth",undefined,authorization(selected.token),200,"GET")).user,null);
 assert.equal((await api("auth",undefined,authorization(token),200,"GET")).user.email,email);
 assert.equal((await api("auth",undefined,authorization(demo.token),200,"GET")).user.id,demo.user.id);
 await api("auth",{action:"logout"},{...json,...authorization(demo.token)});
 assert.equal((await api("auth",undefined,authorization(demo.token),200,"GET")).user,null);
 // Actual browser preview embedding on a separate local origin. The frame
 // remains on the application's own origin, so its normal auth works.
 const appMarkup="<!doctype html><title>Fictional preview</title><iframe title='Fixture preview' src='"+base+"/app' width='1200' height='900'></iframe>";
 other=createServer((req,res)=>{res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});res.end(req.url==="/preview"?appMarkup:"<!doctype html><title>Second local origin</title>");});
 other.listen(0,"127.0.0.1");await once(other,"listening");
 const sibling="http://127.0.0.1:"+other.address().port,crossSite="http://localhost:"+other.address().port;
 browser=await chromium.launch({...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{}),headless:true,args:["--disable-dev-shm-usage","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
 const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce"});
 const external=[],errors=[],sent=[];const allowed=[base,sibling,crossSite];
 await context.route(url=>!allowed.includes(url.origin),r=>{external.push(new URL(r.request().url()).origin);return r.abort()});
 const page=await context.newPage();
 page.on("pageerror",e=>errors.push(e.message));
 page.on("request",r=>{if(r.method()==="POST"&&r.url()===base+"/api/v1/projects")sent.push(Boolean(r.headers().authorization)||Boolean(r.headers()["x-dba-session"]));});
 await page.goto(sibling+"/preview");
 const frame=page.frameLocator("iframe");
 await frame.getByLabel("Work email").fill(email);await frame.getByLabel("Password",{exact:true}).fill(ownerPass);
 await frame.getByRole("button",{name:"Sign in securely"}).click();
 const frameEl=await page.locator("iframe").elementHandle();
 const child=await frameEl.contentFrame();assert.ok(child);
 await child.waitForFunction(()=>Boolean(localStorage.getItem("dba_session_token")));
 const beforeEmbed=await count();
 const status=await child.evaluate(async()=>{const r=await fetch("/api/v1/projects",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"Synthetic preview project"})});return r.status});
 assert.equal(status,201);assert.equal(await count(),beforeEmbed+1);assert.equal(sent.at(-1),true);
 // XHR bypasses the fetch interceptor, checking own-origin cookie transport
 // directly without exposing the cookie or a real credential.
 const cookieState=await context.cookies(base);
 assert.ok(cookieState.some(c=>c.name==="dba_session"&&c.httpOnly&&c.secure&&c.sameSite==="None"));
 const statusCookie=await child.evaluate(()=>new Promise((resolve,reject)=>{const req=new XMLHttpRequest();req.open("POST","/api/v1/projects");req.setRequestHeader("Content-Type","application/json");req.onload=()=>resolve(req.status);req.onerror=reject;req.send(JSON.stringify({name:"Synthetic cookie project"}))}));
 assert.equal(statusCookie,201);assert.equal(await count(),beforeEmbed+2);
 const beforeForeign=await count();
 // Cross-origin browser requests are refused by the production proxy. The
 // test asserts no synthetic project row is written, not CORS response access.
 for(const origin of [sibling,crossSite]){
   await page.goto(origin+"/fixture");
   await page.evaluate(async url=>{await fetch(url,{method:"POST",mode:"no-cors",credentials:"include",headers:{"Content-Type":"text/plain"},body:JSON.stringify({name:"Synthetic rejected project"})})},base+"/api/v1/projects").catch(()=>undefined);
   assert.equal(await count(),beforeForeign);
 }
 // Recover from a deterministic synthetic HTTP failure without touching the
 // disposable schema or PostgreSQL server. The first logout is fulfilled by
 // Playwright; the retry reaches the actual production API and fixture DB.
 await page.goto(sibling+"/preview");
 const retryFrame=page.frameLocator("iframe");
 const signOut=retryFrame.getByRole("button",{name:"Sign out",exact:true});
 const ownerLabel=retryFrame.locator("aside").getByText(email,{exact:true});
 await ownerLabel.waitFor({state:"visible"});await signOut.waitFor({state:"visible"});
 const retryChild=await (await page.locator("iframe").elementHandle()).contentFrame();assert.ok(retryChild);
 const browserToken=await retryChild.evaluate(()=>localStorage.getItem("dba_session_token"));
 assert.equal(typeof browserToken,"string");assert.ok(browserToken!==token);
 const beforeLogoutCookie=(await context.cookies(base)).find(c=>c.name==="dba_session");
 assert.ok(beforeLogoutCookie);
 let logoutAttempts=0;
 await context.route(base+"/api/v1/auth",async route=>{
   const req=route.request();
   if(req.method()==="POST"&&req.postDataJSON()?.action==="logout"){
     logoutAttempts++;
     if(logoutAttempts===1)return route.fulfill({status:503,json:{error:"Unable to revoke session; retry sign-out"}});
   }
   return route.fallback();
 });
 await signOut.click();
 const logoutAlert=retryFrame.getByRole("alert").filter({hasText:/sign-out could not be confirmed/i});
 await logoutAlert.waitFor({state:"visible"});
 assert.equal(logoutAttempts,1);
 assert.ok(await retryChild.evaluate(()=>localStorage.getItem("dba_session_token"))===browserToken);
 assert.ok((await context.cookies(base)).find(c=>c.name==="dba_session")?.value===beforeLogoutCookie.value);
 assert.equal((await api("auth",undefined,authorization(browserToken),200,"GET")).user.email,email);
 assert.equal(await ownerLabel.isVisible(),true);
 const retryLogout=logoutAlert.getByRole("button",{name:"Retry sign-out"});
 await retryLogout.click();
 await retryFrame.getByRole("button",{name:"Sign in securely"}).waitFor({state:"visible"});
 assert.equal(logoutAttempts,2);
 assert.ok(await retryChild.evaluate(()=>localStorage.getItem("dba_session_token"))===null);
 assert.equal((await context.cookies(base)).some(c=>c.name==="dba_session"),false);
 assert.equal((await api("auth",undefined,authorization(browserToken),200,"GET")).user,null);
 assert.equal((await api("auth",undefined,authorization(token),200,"GET")).user.email,email);
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 await context.close();await browser.close();browser=null;
 console.log("PASS production request admission: actual Next proxy, synthetic native/signup/login/demo/logout, cookie-only refusal, explicit token verification, selected-session logout, embedded own-origin bearer and cookie requests, cross-origin refusal, synthetic logout failure and real API retry without source data or external requests.");
} finally {
 await browser?.close();
 if(other)await new Promise(resolve=>other.close(resolve));
 if(app&&app.exitCode===null){app.kill("SIGTERM");await once(app,"exit").catch(()=>undefined);}
 if(log)await new Promise(resolve=>log.end(resolve));
 if(admin)await admin.end().catch(()=>undefined);
 if(started)try{pg("pg_ctl",["-D",data,"-m","fast","stop"])}catch{/* fixture cleanup */}
 await fs.rm(dir,{recursive:true,force:true});
}
