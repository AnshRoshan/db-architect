/** Bun entry point for the offline review. It reads only explicitly named
 * regular local files, writes a compact JSON report to stdout, and never
 * logs parser errors, input paths or user data on failure. */
import { constants, openSync, fstatSync, closeSync, readSync } from "node:fs";
import { buildOfflineReview, OFFLINE_POLICIES, type OfflinePolicy } from "../src/lib/offline-review";
import { OFFLINE_INPUT_MAX_BYTES, OfflineReviewError, fail } from "../src/lib/offline-review-input";

const usage="Usage: bun --no-install --no-env-file run --silent review --before FILE.json --after FILE.json [--policy report-only|require-review]\n";
const messages:Record<string,string>={
  invalid_arguments:"Use the documented arguments and a supported policy.",
  input_unavailable:"An input is not a readable regular local file.",
  input_limit:"Input exceeds the supported size, depth or structure limit.",
  invalid_json:"Input is not valid UTF-8 JSON.",
  duplicate_json_key:"Input contains duplicate JSON object keys.",
  unsupported_format:"Input format, version or engine is not supported.",
  invalid_shape:"Input does not match the required fixture structure.",
  invalid_identifier:"Input has an unsupported structural identifier.",
  unsupported_type:"Input contains an unsupported field type.",
  unsupported_metadata:"Input contains metadata outside the supported subset.",
  ambiguous_identity:"Input contains an ambiguous or duplicate identity.",
  invalid_reference:"Input contains an invalid or out-of-scope reference.",
  scope_mismatch:"The two supplied logical scopes do not match exactly.",
  internal_review_error:"A bounded deterministic review could not be produced.",
};
function args(argv:string[]){
  const values=new Map<string,string>();
  for(let i=0;i<argv.length;i+=2){
    const k=argv[i],v=argv[i+1];
    if(!["--before","--after","--policy"].includes(k)||!v||v.startsWith("--")||values.has(k))return fail("invalid_arguments");
    values.set(k,v);
  }
  const before=values.get("--before"),after=values.get("--after"),policy=values.get("--policy")??"report-only";
  if(!before||!after||!OFFLINE_POLICIES.includes(policy as OfflinePolicy))return fail("invalid_arguments");
  return {before,after,policy:policy as OfflinePolicy};
}
function readLocal(path:string):string{
  // Opening nonblocking avoids hanging on a FIFO. Refuse nonregular files and
  // read at most one byte beyond the cap, even if a file grows after fstat.
  let fd:number|undefined;
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK);
    const info=fstatSync(fd);
    if(!info.isFile())return fail("input_unavailable");
    if(info.size>OFFLINE_INPUT_MAX_BYTES)return fail("input_limit");
    const data=Buffer.alloc(OFFLINE_INPUT_MAX_BYTES+1);
    let used=0;
    while(used<data.length){
      const n=readSync(fd,data,used,data.length-used,null);
      if(!n)break;
      used+=n;
    }
    if(used>OFFLINE_INPUT_MAX_BYTES)return fail("input_limit");
    try{return new TextDecoder("utf-8",{fatal:true}).decode(data.subarray(0,used));}
    catch{return fail("invalid_json");}
  }catch(e){
    if(e instanceof OfflineReviewError)throw e;
    return fail("input_unavailable");
  }finally{
    if(fd!==undefined)closeSync(fd);
  }
}
function main(){
  if(process.argv.length===3&&process.argv[2]==="--help"){process.stdout.write(usage);return;}
  try{
    const options=args(process.argv.slice(2));
    const report=buildOfflineReview(readLocal(options.before),readLocal(options.after),options.policy);
    process.stdout.write(JSON.stringify(report)+"\n");
    process.exitCode=report.policy.exitCode;
  }catch(e){
    const code=e instanceof OfflineReviewError?e.code:"internal_review_error";
    process.stderr.write(JSON.stringify({error:code,message:messages[code]??messages.internal_review_error})+"\n");
    process.exitCode=1;
  }
}
main();
