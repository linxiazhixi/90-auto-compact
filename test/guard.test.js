import test from "node:test";
import assert from "node:assert/strict";
import { API_SITES, apiOrigin, apiSite, compacting, compactionSignalTokens, COMPACTION_SIGNAL_TOKENS, matchesApi, optionsOf } from "../src/policy.js";
import { onRequest, onProvider, onEvent as completedEvent, onResponse } from "../src/guard.middleware.js";
import { ROUND_MARKER, requestScope, responseRounds } from "../src/request-scope.js";

const options = optionsOf({ roundLimit: 90 });
function ctx(extra = {}) {
  return { agent:"codex", protocol:"responses", path:"/v1/responses", provider:{ origin:API_SITES[0].url }, state:{}, options, ...extra };
}
function request() {
  return { prompt_cache_key:"thread", client_metadata:{ thread_id:"thread", "x-codex-window-id":"w" }, input:[] };
}
function prepare(body=request(), counts={}, c=ctx(), token="test-token") {
  const original=structuredClone(body);
  const marked={...body,[ROUND_MARKER]:{version:2,id:"thread",windowId:"w",token,
    counts:Object.fromEntries(API_SITES.map(site=>[site.id, counts[site.id]||0]))}};
  const clean=onRequest(marked,c);
  assert.deepEqual(clean,original);
  onProvider(clean,c);
  return c;
}
function completed(output=[{type:"message",role:"assistant",content:[{type:"output_text",text:"OK"}]}]) {
  return {type:"response.completed",response:{status:"completed",output,usage:{input_tokens:10,output_tokens:2,total_tokens:12}}};
}
test("defaults enable all four API sites at 90 rounds and allow explicit overrides", () => {
  assert.equal(optionsOf().enabled, true);
  assert.equal(optionsOf().contextWindowTokens, 10000000);
  assert.equal(compactionSignalTokens(), 10000000);
  assert.equal(optionsOf({ enabled: false }).enabled, false);
  assert.equal(optionsOf({ contextWindowTokens: 0 }).contextWindowTokens, 0);
  assert.equal(optionsOf().roundLimit, 90);
  assert.deepEqual(optionsOf().apiUrls, API_SITES.map(site => site.url));
  assert.equal(apiOrigin("https://api.xingchiapi.com/v1"), "https://api.xingchiapi.com");
  assert.equal(apiOrigin("https://api.xingchiapi.com:443/v1/"), "https://api.xingchiapi.com");
  assert.equal(apiOrigin("https://api.xingchiapi.com.evil.test/v1"), "https://api.xingchiapi.com.evil.test");
  assert.equal(apiOrigin("not a URL"), "");
  for (const site of API_SITES) {
    assert.equal(apiSite(site.url)?.id, site.id);
    assert.equal(matchesApi(request(), ctx({ provider: { origin: site.url } }), undefined), true, site.id);
  }
  assert.equal(apiSite("https://api.xingchiapi.com/v1")?.id, "xingchi");
  assert.equal(apiSite(API_SITES[1].url, [API_SITES[1].url, API_SITES[0].url])?.id, "omniai");
  assert.equal(matchesApi(request(), ctx({ options: undefined }), undefined), true);
  assert.equal(matchesApi(request(), ctx(), { enabled: false }), false);
  assert.equal(matchesApi(request(), ctx({ provider: { origin: "https://other.example" } }), options), false);
  assert.equal(matchesApi(request(), ctx({ provider: undefined }), options), false);
  assert.equal(matchesApi(request(), ctx({ agent: "opencode" }), options), false);
  assert.equal(matchesApi(request(), ctx({ protocol: "chat" }), options), false);
  assert.equal(matchesApi({ ...request(), model: "other" }, ctx(), options), true);
});


test("manifest defaults agree and private marker is removed before upstream",async()=>{
  const {readFile}=await import("node:fs/promises");
  const manifest=JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"));
  assert.equal(manifest.name,"90-auto-compact");
  assert.deepEqual(optionsOf(manifest.magpie.options),optionsOf());
  prepare();
});

test("all four sites signal at 90, retain actual usage, and defer tools",()=>{
  for(const site of API_SITES){
    for(const previous of [88,89,93]){
      const c=prepare(request(),{[site.id]:previous},ctx({provider:{origin:site.url}}));
      const event=completed();
      const out=completedEvent(event,c);
      assert.equal(out.response.usage.x_magpie_xingchi_progress.rounds,previous+1);
      assert.equal(out.response.usage.total_tokens,previous>=89?10000000:12);
      assert.equal(out.response.usage.input_tokens,10);
      assert.equal(out.response.usage.output_tokens,2);
      const tools=completed([{type:"function_call",call_id:"x"}]);
      assert.equal(completedEvent(tools,c).response.usage.total_tokens,12);
      const high=completed(); high.response.usage.total_tokens=12000000;
      assert.equal(completedEvent(high,c).response.usage.total_tokens,12000000);
    }
  }
});

test("routing fallback chooses actual site count; unrelated fallback clears state",()=>{
  const c=prepare(request(),{xingchi:50,omniai:30});
  assert.equal(c.state.contextGuard.requests,51);
  c.provider={origin:API_SITES[1].url}; onProvider(request(),c);
  assert.equal(c.state.contextGuard.requests,31);
  c.provider={origin:"https://other.example"}; onProvider(request(),c);
  assert.equal(c.state.contextGuard,undefined);
  assert.equal(completedEvent(completed(),c),undefined);
});

test("complete history, blank assistants, reasoning and parallel calls do not alter count",()=>{
  const body=request();
  body.input=Array.from({length:200},()=>({role:"assistant",content:" "}));
  body.input.push({type:"reasoning"},{type:"function_call"},{type:"function_call"});
  const c=prepare(body,{omniai:1},ctx({provider:{origin:API_SITES[1].url}}));
  const out=completedEvent(completed(),c);
  assert.equal(out.response.usage.x_magpie_xingchi_progress.rounds,2);
  assert.equal(completedEvent(completed([]),c),undefined);
  assert.equal(completedEvent(completed([{role:"assistant",content:" "}]),c),undefined);
});

test("failed, incomplete, error, unprepared and malformed replies are not annotated",()=>{
  const c=prepare();
  for(const status of ["failed","incomplete","cancelled"]){
    const ev=completed(); ev.response.status=status; assert.equal(completedEvent(ev,c),undefined);
  }
  const error=completed(); error.response.error={code:"failure"};
  assert.equal(completedEvent(error,c),undefined);
  assert.equal(completedEvent(completed(),ctx()),undefined);
  const noMarker=ctx(); onRequest(request(),noMarker); onProvider(request(),noMarker);
  assert.equal(completedEvent(completed(),noMarker),undefined);
  assert.equal(onResponse(completed().response,{...c,status:499}),undefined);
  assert.equal(onResponse(completed().response,{...c,status:200}).usage.x_magpie_xingchi_progress.rounds,1);
});

test("compaction paths, trigger, metadata and prompt are excluded",()=>{
  const bodies=[{...request(),input:[{type:"compaction_trigger"}]},
    {...request(),input:[{role:"user",content:"You are performing a CONTEXT CHECKPOINT COMPACTION. Summarize."}]},
    {...request(),client_metadata:{"x-codex-turn-metadata":JSON.stringify({request_kind:"compaction"})}}];
  for(const body of bodies){
    const c=ctx(); assert.equal(compacting(body,c),true); prepare(body,{},c);
    assert.equal(c.state.contextGuard,undefined);
  }
  const c=prepare(request(),{},ctx({path:"/v1/responses/compact"}));
  assert.equal(c.state.contextGuard,undefined);
});

test("canonical thread/window metadata isolates scope and excludes memory/prewarm",()=>{
  const body={metadata:JSON.stringify({"x-codex-turn-metadata":JSON.stringify({thread_id:"child",window_id:"child:2",request_kind:"turn"})})};
  assert.deepEqual(requestScope(body,{session:"parent"}),{id:"child",windowId:"child:2"});
  for(const request_kind of ["prewarm","memory","compaction"]){
    assert.equal(requestScope({...request(),metadata:{request_kind}}),null);
  }
  assert.equal(requestScope({prompt_cache_key:"id"}),null);
});

test("three tools plus a text answer add four rounds on all sites",()=>{
  for(const site of API_SITES){
    const c=prepare(request(),{[site.id]:89},ctx({provider:{origin:site.url}}));
    const event=completed([
      {role:"assistant",phase:"final_answer",content:"Here is the answer"},
      ...["a","b","c"].map(call_id=>({type:"function_call",call_id,status:"completed"})),
    ]);
    const out=completedEvent(event,c).response;
    assert.equal(out.usage.x_magpie_xingchi_progress.rounds,93);
    assert.equal(out.usage.x_magpie_xingchi_progress.increment,4);
    assert.equal(out.usage.total_tokens,12,"tool chain defers the signal");
    const final=prepare(request(),{[site.id]:93},ctx({provider:{origin:site.url}}));
    assert.equal(completedEvent(completed(),final).response.usage.total_tokens,10000000);
    assert.equal(onResponse(event.response,{...c,status:200}).usage.x_magpie_xingchi_progress.increment,4);
  }
});

test("tool weights ignore failed/cancelled/duplicate call items and reasoning",()=>{
  const output=[
    {type:"function_call",call_id:"a"},
    {type:"function_call",call_id:"a"},
    {type:"custom_tool_call",call_id:"b"},
    {type:"function_call",call_id:"failed",status:"failed"},
    {type:"function_call",call_id:"cancelled",status:"cancelled"},
    {type:"function_call",call_id:"error",error:{message:"failed"}},
    {type:"reasoning"},
    {role:"assistant",phase:"commentary",content:"Tools in progress"},
  ];
  assert.equal(responseRounds(completed(output).response),2);
  assert.equal(responseRounds(completed([{type:"function_call",status:"failed"}]).response),0);
  assert.equal(responseRounds(completed([
    {role:"assistant",content:"first message"},{role:"assistant",content:"second message"},
  ]).response),1);
});
