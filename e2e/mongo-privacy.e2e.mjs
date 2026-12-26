// Real production-app Mongo credential privacy regression. Creates a disposable
// loopback application metadata PostgreSQL fixture; never connects to MongoDB
// or an external host. All URI markers, credentials and IDs are synthetic.
// MONGO_PRIVACY_TEST_PG_ROOT=/path/to/local/postgres CHROMIUM_EXECUTABLE=/path/to/chromium node e2e/mongo-privacy.e2e.mjs
import assert from "node:assert/strict";
import { execFileSync,spawn } from "node:child_process";
import { createCipheriv,createHash,randomBytes,randomUUID } from "node:crypto";
import { createWriteStream,existsSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { Client } from "pg";
import { chromium } from "playwright";

const pgRoot=process.env.MONGO_PRIVACY_TEST_PG_ROOT;
assert.ok(pgRoot&&existsSync(path.join(pgRoot,"bin","initdb"))&&existsSync(path.join(pgRoot,"bin","pg_ctl")),"Provide an isolated local PostgreSQL installation, not a database URL");
assert.ok(existsSync(".next/BUILD_ID"),"Run the production build first");
const dir=await fs.mkdtemp(path.join(os.tmpdir(),"dba-mongo-privacy-fixture-"));
await fs.chmod(dir,0o700);
const password=()=>randomBytes(24).toString("base64url");
const dbPass=password(),ownerPass=password(),secret=password()+password(),marker="SYNTHETIC_MONGO_URI_MARKER_"+randomBytes(6).toString("hex");
const email="mongo-privacy-owner@fixture.test";
const childEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:dir,LANG:"C.UTF-8",LC_ALL:"C.UTF-8",LD_LIBRARY_PATH:path.join(pgRoot,"lib")};
const pg=(bin,args)=>execFileSync(path.join(pgRoot,"bin",bin),args,{env:childEnv,stdio:"ignore"});
async function freePort(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
// A disposable TCP sentinel detects accidental connect attempts to the
// otherwise valid synthetic URI. It never implements MongoDB or accepts
// authentication; any unexpected connection is destroyed immediately.
let sourceConnections=0;
const sentinel=net.createServer(socket=>{sourceConnections++;socket.destroy();});
sentinel.listen(0,"127.0.0.1");await once(sentinel,"listening");
const unusedMongoPort=sentinel.address().port;
const pgPort=await freePort();let appPort=await freePort();while(appPort===pgPort)appPort=await freePort();
const base=`http://127.0.0.1:${appPort}`;
assert.equal(new Set([pgPort,appPort,unusedMongoPort]).size,3);
const appUrl=`postgresql://fixture_admin:${dbPass}@127.0.0.1:${pgPort}/postgres`;
const validUri=`mongodb://fixture_user:${marker}@127.0.0.1:${unusedMongoPort}/fixture?authSource=admin`;
const malformed=`mongodb://fixture_user:${marker}`;
const legacyUri=`${validUri}&proxyPassword=${marker}`;
let app=null,admin=null,browser=null,started=false,log=null;
const data=path.join(dir,"data"),logFile=path.join(dir,"app.log");
// Reproduce only the existing application envelope for a deliberately malformed
// *fictional* legacy credential row; never decrypt any user or customer data.
function envelope(payload){
  const iv=randomBytes(12),key=createHash("sha256").update(secret).digest(),cipher=createCipheriv("aes-256-gcm",key,iv);
  const encrypted=Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload))),cipher.final()]);
  return {secretRef:`local-kms:${randomUUID()}`,secretCiphertext:`v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${encrypted.toString("base64url")}`};
}
const checkRedacted=(value,label)=>assert.ok(!JSON.stringify(value).includes(marker),`${label} disclosed a synthetic credential marker`);
async function api(route,body,token,status,method="POST"){
  const response=await fetch(base+"/api/v1/"+route,{method,headers:{"content-type":"application/json",...(token?{authorization:`Bearer ${token}`}:{})},...(method==="GET"?{}:{body:JSON.stringify(body)})});
  const data=await response.json();checkRedacted(data,`${method} ${route}`);assert.equal(response.status,status,`${method} ${route}: expected ${status}, got ${response.status}`);return data;
}
try{
  const pwfile=path.join(dir,"password");await fs.writeFile(pwfile,dbPass,{mode:0o600});
  const share=path.join(pgRoot,"share","postgresql");
  pg("initdb",["-D",data,...(existsSync(share)?["-L",share]:[]),"-U","fixture_admin","--auth-local=trust","--auth-host=scram-sha-256",`--pwfile=${pwfile}`,"--no-locale","--encoding=UTF8"]);
  pg("pg_ctl",["-D",data,"-l",path.join(dir,"pg.log"),"-o",`-h 127.0.0.1 -p ${pgPort} -c unix_socket_directories=''`,"start"]);started=true;
  admin=new Client({host:"127.0.0.1",port:pgPort,user:"fixture_admin",password:dbPass,database:"postgres",ssl:false});await admin.connect();
  log=createWriteStream(logFile,{flags:"a",mode:0o600});
  app=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(appPort)],{
    env:{PATH:childEnv.PATH,HOME:dir,LANG:"C.UTF-8",NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",DATABASE_URL:appUrl,DB_ARCHITECT_SECRET:secret,
      MONGODB_LOG_ALL:"debug",MONGODB_LOG_COMMAND:"debug"},stdio:["ignore","pipe","pipe"]});
  app.stdout.pipe(log,{end:false});app.stderr.pipe(log,{end:false});
  for(let i=0;i<100;i++){if(app.exitCode!==null)throw Error("Synthetic app exited");try{if((await fetch(base)).ok)break;}catch{/* boot */}await new Promise(r=>setTimeout(r,300));}
  const owner=await api("auth",{action:"signup",name:"Synthetic Mongo owner",email,password:ownerPass,workspace:"Isolated Mongo privacy fixture"},null,201);
  const projectId=owner.project.id,token=owner.token;
  // Ad-hoc malformed URI never reaches a source connection; no leaked driver text.
  for(const route of ["connections/test","connections/schemas","scans","connections"]){
    await api(route,{projectId,engine:"mongodb",uri:malformed,database:"fixture"},token,400);
  }
  await api("connections",{projectId,engine:"mongodb",uri:`mongodb://fixture:${marker}%00@localhost/?authMechanism=PLAIN`,database:"fixture"},token,400);
  const created=await api("connections",{projectId,engine:"mongodb",name:"Sanitized Mongo endpoint fixture",uri:validUri,database:"fixture"},token,201);
  const id=created.connection.id;
  assert.equal(created.connection.maskedConnection,"mongodb://***@configured-endpoint");
  const row=()=>admin.query("SELECT host,masked_connection,username,port,last_test_result,last_tested_at,status,secret_ref,secret_ciphertext FROM database_connections WHERE id=$1",[id]).then(r=>r.rows[0]);
  const fresh=await row();checkRedacted(fresh,"new stored public metadata/envelope");
  assert.equal(fresh.host,"MongoDB endpoint (hidden)");assert.equal(fresh.username,null);assert.equal(fresh.port,null);
  // Recreate a historical synthetic row that had unsafe display/error fields,
  // with a malformed URI encrypted using the generated fixture key.
  const old=envelope({uri:malformed,database:"fixture",sampleSize:10});
  await admin.query("UPDATE database_connections SET host=$1,masked_connection=$1,username=$2,port=12345,last_test_result=$3,status='error',secret_ref=$4,secret_ciphertext=$5 WHERE id=$6",
    [legacyUri,marker,JSON.stringify({ok:false,latencyMs:3,error:legacyUri,version:marker,detail:{uri:legacyUri}}),old.secretRef,old.secretCiphertext,id]);
  const publicRow=(await api(`connections?projectId=${projectId}`,null,token,200,"GET")).connections.find(c=>c.id===id);
  assert.equal(publicRow.host,"MongoDB endpoint (hidden)");assert.equal(publicRow.username,null);assert.equal(publicRow.port,null);
  assert.equal(publicRow.maskedConnection,"mongodb://***@configured-endpoint");
  assert.deepEqual(Object.keys(publicRow.lastTestResult).sort(),["error","latencyMs","ok"]);
  assert.ok(!("secretCiphertext" in publicRow)&&!("secretRef" in publicRow));
  assert.equal((await row()).host,legacyUri,"GET only sanitizes response and does not bulk-rewrite legacy records");
  // Actual user entry point demonstrates reader-side display protection. The
  // browser only reaches this loopback synthetic app.
  browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:"reduce"});
  const external=[],pageErrors=[];
  await context.route("**/*",route=>{const u=new URL(route.request().url());if(u.origin!==base){external.push(u.origin);return route.abort();}return route.continue();});
  const page=await context.newPage();page.on("pageerror",e=>pageErrors.push(e.message));
  await page.goto(base+"/app#connect");await page.getByLabel("Work email").fill(email);await page.getByLabel("Password",{exact:true}).fill(ownerPass);await page.getByRole("button",{name:"Sign in securely"}).click();
  await page.getByText("mongodb://***@configured-endpoint",{exact:true}).waitFor({timeout:30000});
  assert.ok(!(await page.locator("body").innerText()).includes(marker));
  assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);
  await browser.close();browser=null;
  // Saved, legacy malformed URI: discovery, scan, preview and test are all
  // refused by constructor parsing, without contacting MongoDB.
  await api("connections/schemas",{connectionId:id},token,502);
  await api("scans",{projectId,connectionId:id},token,502);
  const seeded=await api("architecture",{action:"seed_demo",projectId},token,200);
  const mongoScan=seeded.scans.find(s=>s.engine==="mongodb");assert.ok(mongoScan,"Synthetic Mongo metadata fixture");
  await api("transform",{action:"preview",scanId:mongoScan.id,targetEngine:"postgres",source:"live",connectionId:id,consent:true},token,502);
  await api("connections",{connectionId:id,uri:malformed},token,400,"PATCH");
  assert.equal((await row()).secret_ref,old.secretRef,"Rejected rotation must preserve generation");
  const tested=await api("connections/test",{connectionId:id},token,200);
  assert.equal(tested.ok,false);assert.ok(tested.error);
  const testedRow=await row();checkRedacted(testedRow,"stored test metadata");assert.equal(testedRow.host,"MongoDB endpoint (hidden)");
  assert.deepEqual(Object.keys(testedRow.last_test_result).sort(),["error","latencyMs","ok"]);
  const rotated=await api("connections",{connectionId:id,uri:validUri},token,200,"PATCH");
  assert.equal(rotated.connection.status,"created");
  const rotatedRow=await row();assert.notEqual(rotatedRow.secret_ref,old.secretRef);assert.equal(rotatedRow.last_test_result,null);assert.equal(rotatedRow.last_tested_at,null);checkRedacted(rotatedRow,"rotated metadata");
  const revoked=await api("connections",{connectionId:id,action:"revoke"},token,200,"PATCH");assert.equal(revoked.connection.hasCredentials,false);
  await api("connections/test",{connectionId:id},token,400);
  const revokedRow=await row();assert.equal(revokedRow.status,"revoked");assert.equal(revokedRow.secret_ciphertext,null);checkRedacted(revokedRow,"revoked metadata");
  const audit=(await admin.query("SELECT detail FROM audit_logs WHERE project_id=$1",[projectId])).rows;checkRedacted(audit,"stored audit details");
  assert.equal(sourceConnections,0,"No valid saved Mongo URI should ever open a source connection during this fixture");
  if(app.exitCode===null){const closed=once(app,"close");app.kill("SIGTERM");await closed;}app=null;
  const finished=once(log,"finish");log.end();await finished;log=null;
  checkRedacted(await fs.readFile(logFile,"utf8"),"application logs even with Mongo debug environment enabled");
  console.log("PASS production Mongo privacy regression: invalid ad-hoc/saved URI, opaque fresh and legacy Connect display, redacted API/errors/metadata/test/audit/logs, discovery/scan/preview refuse, safe rotate/revoke, no external browser requests or Mongo source connection.");
}finally{
  await browser?.close().catch(()=>undefined);
  if(app&&app.exitCode===null){app.kill("SIGTERM");await once(app,"exit").catch(()=>undefined);}
  if(log)log.end();
  await admin?.end().catch(()=>undefined);
  await new Promise(resolve=>sentinel.close(resolve));
  if(started)try{pg("pg_ctl",["-D",data,"-m","fast","stop"]);}catch{/* cleanup */}
  await fs.rm(dir,{recursive:true,force:true});
}
