import {test,expect} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createChannelCounter} from "../src/channel-counter.js";
import {createProgressHooks} from "../src/progress.hooks.js";
import {onRequest,onProvider,onEvent} from "../src/guard.middleware.js";
import {API_SITES} from "../src/policy.js";

test("native hooks isolate four sites, failures, duplicates, windows and host restart",async()=>{
  const root=await mkdtemp(join(tmpdir(),"magpie-counter-"));
  const counter=createChannelCounter({dataDirectory:root});
  const rows=[];
  const host={counter,store:{record:async row=>rows.push(row)}};
  let hooks=createProgressHooks(()=>host);
  let tokenIndex=0;
  async function run(siteId,{success=true,blank=false,tools=false,duplicate=false,id="same",windowId="window"}={}){
    const site=API_SITES.find(s=>s.id===siteId);
    const body={input:[{role:"assistant",content:" "},{role:"assistant",content:"old other-site answer"}],
      client_metadata:{thread_id:id,"x-codex-window-id":windowId}};
    const native={agent:"codex",protocol:"responses",origin:"local",session:id,options:{},state:{}};
    const marked=await hooks.onRequest(body,native);
    const middleware={agent:"codex",protocol:"responses",provider:{origin:site.url},state:{},options:{}};
    const clean=onRequest(marked,middleware); onProvider(clean,middleware);
    let reply={status:"completed",output:blank?[{role:"assistant",content:" "}]:tools?
      [{type:"function_call",call_id:"a"},{type:"function_call",call_id:"b"}]:[{role:"assistant",content:"OK"}],
      usage:{input_tokens:10,output_tokens:2,total_tokens:12}};
    reply=onEvent({type:"response.completed",response:reply},middleware)?.response||reply;
    await hooks.onResponse(reply,{...native,request:body,success});
    if(duplicate) await hooks.onResponse(reply,{...native,request:body,success});
    return reply;
  }
  try{
    await hooks.onResponse({}, {success:false,state:{}});
    await hooks.onResponse({}, {success:true,state:{}});
    for(let n=1;n<=50;n++) expect((await run("xingchi")).usage.x_magpie_xingchi_progress.rounds).toBe(n);
    await run("omniai",{success:false});
    await run("omniai",{blank:true});
    expect((await run("omniai",{duplicate:true})).usage.x_magpie_xingchi_progress.rounds).toBe(1);
    for(let n=2;n<=30;n++) expect((await run("omniai")).usage.x_magpie_xingchi_progress.rounds).toBe(n);
    expect((await run("xingchi")).usage.x_magpie_xingchi_progress.rounds).toBe(51);
    for(const siteId of ["apikey-casa","chatflowsai"]){
      await run(siteId,{success:false}); await run(siteId,{blank:true});
      expect((await run(siteId)).usage.x_magpie_xingchi_progress.rounds).toBe(1);
      expect((await run(siteId,{tools:true})).usage.x_magpie_xingchi_progress.rounds).toBe(2);
      expect((await run(siteId)).usage.x_magpie_xingchi_progress.rounds).toBe(3);
    }
    expect((await run("omniai",{id:"second"})).usage.x_magpie_xingchi_progress.rounds).toBe(1);
    expect((await run("omniai",{windowId:"after-compact"})).usage.x_magpie_xingchi_progress.rounds).toBe(1);
    counter.close();
    host.counter=createChannelCounter({dataDirectory:root});
    hooks=createProgressHooks(()=>host);
    expect((await run("xingchi")).usage.x_magpie_xingchi_progress.rounds).toBe(52);
    expect((await run("omniai")).usage.x_magpie_xingchi_progress.rounds).toBe(31);
    for(let n=32;n<=89;n++) await run("omniai");
    const tools=await run("omniai",{tools:true});
    expect(tools.usage.x_magpie_xingchi_progress.rounds).toBe(90);
    expect(tools.usage.total_tokens).toBe(12);
    expect((await run("omniai")).usage.total_tokens).toBe(10000000);
    expect(rows.at(-1).rounds).toBe(91);
  }finally{
    host.counter.close(); await rm(root,{recursive:true,force:true});
  }
});

test("two hosts commit concurrent successes atomically and duplicate delivery once",async()=>{
  const root=await mkdtemp(join(tmpdir(),"magpie-counter-concurrent-"));
  const first=createChannelCounter({dataDirectory:root});
  const second=createChannelCounter({dataDirectory:root});
  const scope={id:"parallel",windowId:"w"};
  try{
    const markers=await Promise.all(Array.from({length:12},(_,i)=>(i%2?first:second).prepare(scope)));
    const results=await Promise.all(markers.map((marker,i)=>(i%2?first:second).complete({...marker,siteId:"omniai"})));
    expect(results.map(r=>r.rounds).sort((a,b)=>a-b)).toEqual(Array.from({length:12},(_,i)=>i+1));
    const repeat=await second.complete({...markers[0],siteId:"omniai"});
    expect(repeat.duplicate).toBe(true);
    expect((await first.prepare(scope)).counts.omniai).toBe(12);
  }finally{
    first.close(); second.close(); await rm(root,{recursive:true,force:true});
  }
});
