// D327: how long the CLI waits for a PreToolUse hook, and what it does with the call when the time runs out. A stub API on this
// Mac, so no account and no spend. node p28-hook-hold.mjs <timeout seconds|none> <hold ms> [allow|deny]
// SDK 0.3.284, 2026-12-31: timeout 2 s with a 6 s hold: the call did not run. Timeout 1209600 s with a 75 s hold, then allow: it ran.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { createServer } from "node:http";
import { mkdtempSync, existsSync } from "node:fs";
import { join } from "node:path";
const [timeout, holdMs, answer] = [process.argv[2]==="none"?undefined:Number(process.argv[2]), Number(process.argv[3]), process.argv[4]??"allow"];
const root = mkdtempSync("/tmp/hk-"); let n=0;
const send=(res,block,delta,stop)=>{res.writeHead(200,{"content-type":"text/event-stream"});for(const e of [{type:"message_start",message:{id:`m${++n}`,type:"message",role:"assistant",model:"m",content:[],stop_reason:null,usage:{input_tokens:1,output_tokens:1}}},{type:"content_block_start",index:0,content_block:block},{type:"content_block_delta",index:0,delta},{type:"content_block_stop",index:0},{type:"message_delta",delta:{stop_reason:stop},usage:{output_tokens:1}},{type:"message_stop"}])res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);res.end();};
let tr="";
const srv=createServer((q,r)=>{let b="";q.on("data",d=>b+=d);q.on("end",()=>{if(!q.url.includes("/v1/messages")||q.url.includes("count_tokens"))return r.writeHead(404).end("{}");const last=JSON.parse(b).messages.at(-1)?.content;const t=Array.isArray(last)?last.find(c=>c.type==="tool_result"):undefined;if(!t)return send(r,{type:"tool_use",id:"t1",name:"Bash",input:{}},{type:"input_json_delta",partial_json:JSON.stringify({command:`touch ${root}/ran`})},"tool_use");tr=JSON.stringify(t.content);send(r,{type:"text",text:""},{type:"text_delta",text:"finished"},"end_turn");});});
await new Promise(o=>srv.listen(0,"127.0.0.1",o));
const t0=Date.now(); let aborted=null;
const hook=async(i,id,{signal})=>{signal.addEventListener("abort",()=>aborted=Date.now()-t0);await new Promise(o=>setTimeout(o,holdMs));return {hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:answer,permissionDecisionReason:"held"}};};
for await (const m of query({prompt:"go",options:{cwd:root,model:"claude-haiku-4-5",settingSources:[],permissionMode:"default",env:{PATH:process.env.PATH,HOME:root,USER:"x",ANTHROPIC_API_KEY:"sk-ant-api03-MADEUP"+"x".repeat(80),ANTHROPIC_BASE_URL:`http://127.0.0.1:${srv.address().port}`,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"},hooks:{PreToolUse:[{hooks:[hook],...(timeout?{timeout}:{})}]}}})) { if(m.type==="result") console.log(JSON.stringify({timeout,holdMs,answer,ms:Date.now()-t0,subtype:m.subtype,ran:existsSync(join(root,"ran")),aborted,tr})); }
srv.closeAllConnections();srv.close();process.exit(0);
