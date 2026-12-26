// Local synthetic integration only. Requires a production build, openssl,
// Chromium, and an isolated PostgreSQL installation (never a DATABASE_URL).
// Set ASK_DATA_TEST_PG_ROOT to the installation prefix containing bin/initdb,
// bin/pg_ctl, etc. All credentials, DBs, TLS certs and ports are generated here.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { createWriteStream, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { once } from "node:events";
import { Client } from "pg";
import { chromium } from "playwright";

const pgRoot=process.env.ASK_DATA_TEST_PG_ROOT;
assert.ok(pgRoot&&existsSync(path.join(pgRoot,"bin","initdb"))&&existsSync(path.join(pgRoot,"bin","pg_ctl")),"Provide a local PostgreSQL installation (not a customer database).");
assert.ok(existsSync(".next/BUILD_ID"),"Run the production build first");
const dir=await fs.mkdtemp(path.join(os.tmpdir(),"ask-count-fixture-"));
await fs.chmod(dir,0o700);
const password=()=>randomBytes(24).toString("base64url");
const appPass=password(),readerPass=password(),ownerPass=password(),viewerPass=password(),otherPass=password(),secret=password()+password();
const ownerEmail="owner@ask-count-fixture.test";
const viewerEmail="viewer@ask-count-fixture.test";
const otherEmail="other@ask-count-fixture.test";
const childEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:dir,LANG:"C.UTF-8",LC_ALL:"C.UTF-8",LD_LIBRARY_PATH:path.join(pgRoot,"lib")};
const pg=(bin,args)=>execFileSync(path.join(pgRoot,"bin",bin),args,{env:childEnv,stdio:"ignore"});
const openssl=args=>execFileSync("openssl",args,{env:childEnv,stdio:"ignore"});
async function freePort(){
  const server=net.createServer();server.listen(0,"127.0.0.1");await once(server,"listening");const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;
}
const pgPort=await freePort(),appPort=await freePort();
assert.notEqual(pgPort,appPort);
const base=`http://127.0.0.1:${appPort}`;
const appUrl=`postgresql://fixture_admin:${appPass}@127.0.0.1:${pgPort}/postgres`;
let app=null,appLog=null,pgStarted=false,admin=null,source=null,browser=null;
const sourceDb="ask_fixture",host="db.fixture.test",sourceUser="ask_reader";
const data=path.join(dir,"data"),ca=path.join(dir,"ca.crt"),caKey=path.join(dir,"ca.key"),key=path.join(dir,"server.key"),cert=path.join(dir,"server.crt"),csr=path.join(dir,"server.csr");
async function appStop(){if(!app)return;const p=app;app=null;if(p.exitCode===null){p.kill("SIGTERM");await once(p,"exit");}appLog?.end();appLog=null;}
async function appStart(target=null,trust=true){
  await appStop();
  appLog=createWriteStream(path.join(dir,"app.log"),{flags:"a",mode:0o600});
  const env={PATH:childEnv.PATH,HOME:dir,LANG:"C.UTF-8",NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",DATABASE_URL:appUrl,DB_ARCHITECT_SECRET:secret,
    DB_ARCHITECT_HOST_ALLOWLIST:"127.0.0.1",...(trust?{NODE_EXTRA_CA_CERTS:ca}:{}),...(target?{DB_ARCHITECT_ASK_DATA_LIVE:"true",DB_ARCHITECT_ASK_DATA_TARGET:JSON.stringify(target),DB_ARCHITECT_ASK_DATA_REVIEW_SECRET:secret+secret}:{})};
  app=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(appPort)],{env,stdio:["ignore","pipe","pipe"]});
  app.stdout.pipe(appLog,{end:false});app.stderr.pipe(appLog,{end:false});
  for(let i=0;i<80;i++){
    if(app.exitCode!==null)throw Error("Synthetic app exited before readiness");
    try{if((await fetch(base)).ok)return;}catch{/* booting */}
    await new Promise(r=>setTimeout(r,300));
  }
  throw Error("Synthetic app did not boot");
}
async function api(route,body,token,status,method="POST"){
  const r=await fetch(base+"/api/v1/"+route,{method,headers:{"content-type":"application/json",...(token?{authorization:`Bearer ${token}`}:{})},...(method==="GET"?{}:{body:JSON.stringify(body)})});
  const x=await r.json();assert.equal(r.status,status,`${method} ${route} expected ${status}, got ${r.status}: ${String(x.code??x.error??"").slice(0,160)}`);return x;
}
const login=(email,p)=>api("auth",{action:"login",email,password:p},null,200);
const review=(scope,token,status=200)=>api("ask-data/live-count",{action:"review",scope},token,status);
const run=(token,auth,status=200)=>api("ask-data/live-count",{action:"run",token,consent:true},auth,status);
const signup=(email,p,name)=>api("auth",{action:"signup",email,password:p,name,workspace:"Isolated fixture workspace"},null,201);
try{
  const pwfile=path.join(dir,"password");await fs.writeFile(pwfile,appPass,{mode:0o600});
  openssl(["req","-x509","-nodes","-newkey","rsa:2048","-days","1","-keyout",caKey,"-out",ca,"-subj","/CN=Synthetic ask count CA","-addext","basicConstraints=critical,CA:TRUE","-addext","keyUsage=critical,keyCertSign"]);
  openssl(["req","-nodes","-newkey","rsa:2048","-keyout",key,"-out",csr,"-subj",`/CN=${host}`]);
  const extensions=path.join(dir,"extensions");await fs.writeFile(extensions,`subjectAltName=DNS:${host}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`);
  openssl(["x509","-req","-in",csr,"-CA",ca,"-CAkey",caKey,"-CAcreateserial","-days","1","-out",cert,"-extfile",extensions]);
  await fs.chmod(key,0o600);
  const share=path.join(pgRoot,"share","postgresql");
  pg("initdb",["-D",data,...(existsSync(share)?["-L",share]:[]),"-U","fixture_admin","--auth-local=trust","--auth-host=scram-sha-256",`--pwfile=${pwfile}`,"--no-locale","--encoding=UTF8"]);
  pg("pg_ctl",["-D",data,"-l",path.join(dir,"pg.log"),"-o",`-h 127.0.0.1 -p ${pgPort} -c unix_socket_directories='' -c ssl=on -c ssl_cert_file=${cert} -c ssl_key_file=${key}`,"start"]);pgStarted=true;
  admin=new Client({host:"127.0.0.1",port:pgPort,user:"fixture_admin",password:appPass,database:"postgres",ssl:false});await admin.connect();
  await admin.query(`CREATE DATABASE ${sourceDb}`);
  await admin.query(`CREATE ROLE ${sourceUser} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${readerPass}'`);
  await admin.query(`ALTER ROLE ${sourceUser} SET default_transaction_read_only = on`);
  await admin.query(`REVOKE CREATE, TEMP ON DATABASE ${sourceDb} FROM PUBLIC`);
  await admin.query(`GRANT CONNECT ON DATABASE ${sourceDb} TO ${sourceUser}`);
  source=new Client({host:"127.0.0.1",port:pgPort,user:"fixture_admin",password:appPass,database:sourceDb,ssl:false});await source.connect();
  await source.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    CREATE SCHEMA sales; CREATE TABLE sales.orders(id integer PRIMARY KEY);
    INSERT INTO sales.orders SELECT generate_series(1,5);
    CREATE TABLE sales.protected_orders(id integer PRIMARY KEY);
    ALTER TABLE sales.protected_orders ENABLE ROW LEVEL SECURITY;
    CREATE TABLE sales.unapproved(id integer PRIMARY KEY);
    GRANT USAGE ON SCHEMA sales TO ${sourceUser};
    GRANT SELECT ON sales.orders,sales.protected_orders TO ${sourceUser}`);
  await appStart();
  const baseline=spawn(process.execPath,["e2e/ask-data.e2e.mjs"],{env:{PATH:childEnv.PATH,HOME:dir,LANG:"C.UTF-8",ASK_DATA_APP:base,
    ...(process.env.CHROMIUM_EXECUTABLE?{CHROMIUM_EXECUTABLE:process.env.CHROMIUM_EXECUTABLE}:{})},stdio:"inherit"});
  const [baselineExit]=await once(baseline,"exit");assert.equal(baselineExit,0,"Default-off demo browser regression");
  const owner=await signup(ownerEmail,ownerPass,"Fixture Owner"),viewer=await signup(viewerEmail,viewerPass,"Fixture Viewer"),other=await signup(otherEmail,otherPass,"Fixture Other");
  const projectId=owner.project.id,auth=owner.token;
  const org=(await admin.query("SELECT org_id FROM projects WHERE id=$1",[projectId])).rows[0].org_id;
  await admin.query("INSERT INTO organization_members(org_id,user_id,role) VALUES ($1,$2,'viewer')",[org,viewer.user.id]);
  await api("architecture",{action:"create_store",projectId,name:"Synthetic count source",engine:"postgres",role:"analytics"},auth,200);
  const storeId=(await admin.query("SELECT id FROM data_stores WHERE project_id=$1 AND name='Synthetic count source'",[projectId])).rows[0].id;
  const created=await api("connections",{projectId,name:"Dedicated count fixture",engine:"postgres",host,port:pgPort,database:sourceDb,username:sourceUser,password:readerPass,sslMode:"require",schemaSelection:"sales",purpose:"ask_data_count"},auth,201);
  const connectionId=created.connection.id;
  const target={projectId,storeId,connectionId,credentialRef:(await admin.query("SELECT secret_ref FROM database_connections WHERE id=$1",[connectionId])).rows[0].secret_ref,
    host,address:"127.0.0.1",port:pgPort,database:sourceDb,username:sourceUser,tables:["sales.orders","sales.protected_orders"]};
  assert.equal(created.connection.purpose,"ask_data_count");assert.ok(!("secretCiphertext" in created.connection)&&!("secretRef" in created.connection));
  await api("connections/test",{connectionId},auth,403);
  await api("connections/schemas",{connectionId},auth,403);
  await api("connections",{connectionId,purpose:"architecture"},auth,400,"PATCH");
  await api("scans",{projectId,connectionId,dataStoreId:storeId},auth,403);
  await api("ask-data/live-count",{action:"review",scope:{}},auth,403);
  console.log("PASS dedicated credentials refuse legacy paths and disabled pilot");
  await appStart(target);
  const signedIn=await login(ownerEmail,ownerPass),ownerToken=signedIn.token;
  const captured=await api("scans",{projectId,connectionId,dataStoreId:storeId,schemaSelection:"sales"},ownerToken,201);
  const detail=await api(`scans/${captured.scanId}`,null,ownerToken,200,"GET");
  assert.equal(detail.scan.liveCountReady,true);assert.ok(!("liveAnalysisBinding" in detail.scan));
  const scopeFor=name=>({projectId,scanId:captured.scanId,versionId:detail.version.id,entityId:detail.version.model.entities.find(e=>e.name===name).id});
  const scope=scopeFor("sales.orders");
  assert.ok(detail.version.model.entities.find(e=>e.name==="sales.orders").metadata.pgRelationOid);
  await review(scope,viewer.token,403);await review(scope,other.token,403);
  await review({...scope,projectId:other.project.id},ownerToken,403);
  await review({...scope,versionId:other.project.id},ownerToken,403);
  await review(scopeFor("sales.unapproved"),ownerToken,403);
  await api("ask-data/live-count",{action:"review",scope,sql:"SELECT * FROM sales.orders"},ownerToken,400);
  await api("ask-data/live-count",{action:"run",token:"anything",consent:false},ownerToken,400);
  await api("transform",{action:"preview",scanId:captured.scanId,targetEngine:"mysql",source:"live",connectionId,consent:true},ownerToken,403);
  const demo=await api("auth",{action:"demo"},null,200);await review(scope,demo.token,403);
  assert.equal((await admin.query("SELECT count(*)::integer AS n FROM audit_logs WHERE action='ask_data.live_count'")).rows[0].n,0);
  console.log("PASS strict captured TLS scan, purpose isolation, viewer/tenant/demo/scope/SQL/consent denial");
  browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
  const context=await browser.newContext({viewport:{width:1440,height:980},reducedMotion:"reduce",colorScheme:"dark"});
  const calls=[],errors=[],external=[];
  await context.route("**/*",route=>{if(new URL(route.request().url()).origin!==base){external.push(route.request().url());return route.abort();}return route.continue();});
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));page.on("request",r=>{if(r.url().endsWith("/api/v1/ask-data/live-count"))calls.push(r.method());});
  await page.goto(base+"/app#ask-data");
  await page.getByLabel("Work email").fill(ownerEmail);await page.getByLabel("Password",{exact:true}).fill(ownerPass);
  await page.getByRole("button",{name:"Sign in securely"}).click();
  await page.getByRole("button",{name:"Live count · opt-in"}).waitFor({timeout:30000});
  await page.getByRole("button",{name:"Live count · opt-in"}).click();
  assert.equal(calls.length,0);
  await page.getByLabel("Captured table").selectOption({label:"sales.orders"});
  const response=page.waitForResponse(r=>r.url().endsWith("/api/v1/ask-data/live-count")&&r.status()===200);
  await page.getByRole("button",{name:"Prepare live review"}).click();
  const preview=await (await response).json();
  await page.getByLabel("Approved SQL").waitFor();
  assert.match(await page.getByLabel("Approved SQL").innerText(),/FROM ONLY "sales"\."orders"/);
  assert.equal(await page.getByRole("button",{name:"Run approved count"}).isDisabled(),true);
  const screenDir=process.env.ASK_DATA_SCREEN_DIR;
  if(screenDir){await fs.mkdir(screenDir,{recursive:true});await page.screenshot({path:path.join(screenDir,"live-count-review.png"),animations:"disabled"});}
  await page.getByRole("checkbox").check();
  await page.getByRole("button",{name:"Run approved count"}).click();
  const count=page.getByLabel("Live count result");
  await count.waitFor({timeout:25000});assert.match(await count.innerText(),/Observed on approved source\s+5\s+rows/);
  assert.equal(calls.length,2);assert.equal(errors.length,0);assert.equal(external.length,0);
  if(screenDir){await page.screenshot({path:path.join(screenDir,"live-count-result.png"),animations:"disabled"});}
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(400);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(screenDir){await page.screenshot({path:path.join(screenDir,"live-count-390.png"),animations:"disabled",fullPage:true});}
  const browserToken=await page.evaluate(()=>localStorage.getItem("dba_session_token"));
  await run(preview.token,browserToken,409); // same signed principal, spent nonce
  await browser.close();browser=null;
  console.log("PASS actual production UI: explicit review and consent, real count 5, no external requests or browser errors, mobile, spent nonce");
  const protectedPreview=await review(scopeFor("sales.protected_orders"),ownerToken);
  await run(protectedPreview.token,ownerToken,409);
  const privilegePreview=await review(scope,ownerToken);
  await source.query(`GRANT INSERT ON sales.orders TO ${sourceUser}`);
  await run(privilegePreview.token,ownerToken,409);
  await source.query(`REVOKE INSERT ON sales.orders FROM ${sourceUser}`);
  // Untrusted self-signed server must not work without its test CA.
  const tlsPreview=await review(scope,ownerToken);
  await appStart(target,false);
  await run(tlsPreview.token,ownerToken,502);
  await appStart(target);
  const stalePreview=await review(scope,ownerToken);
  await source.query(`DROP TABLE sales.orders; CREATE TABLE sales.orders(id integer PRIMARY KEY); GRANT SELECT ON sales.orders TO ${sourceUser}`);
  await run(stalePreview.token,ownerToken,409);
  const rotationPreview=await review(scope,ownerToken);
  await api("connections",{connectionId,password:password()},ownerToken,200,"PATCH");
  await run(rotationPreview.token,ownerToken,409);
  const audit=(await admin.query("SELECT detail FROM audit_logs WHERE action='ask_data.live_count' ORDER BY created_at")).rows;
  assert.equal(audit.filter(a=>a.detail.status==="completed").length,1);
  assert.equal(audit.filter(a=>a.detail.status==="failed").length,4);
  for(const {detail:d} of audit){assert.equal(d.recipe,"count");assert.ok(Object.keys(d).every(k=>["recipe","status","outcome"].includes(k)));}
  console.log("PASS actual role/RLS/OID drift/credential rotation/TLS certificate refusal, minimal durable audit, zero stored results");
}finally{
  await browser?.close().catch(()=>undefined);
  await appStop().catch(()=>undefined);
  await source?.end().catch(()=>undefined);await admin?.end().catch(()=>undefined);
  if(pgStarted)try{pg("pg_ctl",["-D",data,"-m","fast","stop"]);}catch{/* cleanup */}
  await fs.rm(dir,{recursive:true,force:true});
}
