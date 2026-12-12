import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AgentRunner, ROUTER_TOOLS } from '../lib/agent.mjs';
import { GatewayProvider } from '../lib/gateway-provider.mjs';
import { buildGeminiTextEnvelope, geminiTextEnvelope, selectGeminiTextTools } from '../lib/gemini-compat.mjs';
import { respondStandard } from '../lib/standard-adapter.mjs';

const results=[];
const fakeDoc=(tag,n=48000)=> `${tag}\n` + ('RUBRIC | Training backbone, test-once-per-seed, keep log.\n'.repeat(Math.ceil(n/55)));
const history=[{role:'user',content:[{text:'Read the guide, rubric and source files; finish task, preserving existing changes.'}]}];
for(let i=0;i<9;i++) {
  history.push({type:'function_call',name:'mcp_call',call_id:`call-${i}`,arguments:JSON.stringify({name:'desktop-commander.read_file',arguments_json:JSON.stringify({path:`C:\\lab\\file${i}.md`})})});
  history.push({type:'function_call_output',call_id:`call-${i}`,output:JSON.stringify({content:[{type:'text',text:fakeDoc(`file-${i}`)}]})});
}
const budgets=[96,64,32].map(kb=>kb*1024);
const payloads=budgets.map(maxRequestBytes=>geminiTextEnvelope(history,'Read project files. Use MCP only with precise schemas, do not repeat writes.',ROUTER_TOOLS,{maxRequestBytes}));
const bytes=payloads.map(p=>Buffer.byteLength(JSON.stringify(p),'utf8'));
assert.ok(bytes.every((b,i)=>b<=budgets[i]),`wire body must fit requested budgets: ${bytes}`);
assert.ok(bytes[0]<128*1024);
assert.ok(bytes[2]<bytes[0],`smaller cap must compact further: ${bytes}`);
for(let i=0;i<payloads.length;i++){
  assert.deepEqual(Object.keys(payloads[i]),['contents']);
  const prompt=payloads[i].contents[0].parts[0].text;
  assert.match(prompt,/CONTEXT COMPACTION/);
  assert.match(prompt,/Partial excerpts are NOT evidence/);
  assert.match(prompt,/file-8/,'last tool output retained');
  assert.match(prompt,/OUTPUT CONTRACT FOR THIS TURN/);
}
assert.ok(JSON.stringify(history).includes('file-0'),'original transcript remains full in memory');
assert.ok(JSON.stringify(history).includes('file-8'));

const tinyRepair='SCHEMA RECOVERY 1/2: Return a chatmcp_action tool or final JSON.';
const repaired=geminiTextEnvelope(history,'Follow project safety',ROUTER_TOOLS,{maxRequestBytes:32*1024,repairHint:tinyRepair});
assert.ok(Buffer.byteLength(JSON.stringify(repaired))<=32*1024,'repair text also must fit byte budget');
assert.ok(repaired.contents[0].parts[0].text.endsWith(tinyRepair));
// Multi-byte UTF-8 and JSON escaping must be measured AFTER serializing request.
const hugeVietnamese=[{role:'user',content:[{text:'Tiếng Việt 🌿\\\n'.repeat(30000)}]}];
const vi=geminiTextEnvelope(hugeVietnamese,'Không sửa dữ liệu bừa bãi.',ROUTER_TOOLS,{maxRequestBytes:32*1024});
assert.ok(Buffer.byteLength(JSON.stringify(vi))<=32*1024);
assert.match(vi.contents[0].parts[0].text,/CONTEXT COMPACTION/);
// A full 95-local-tools inventory must degrade cleanly to a smaller text-only
// schema allowlist when a previously supported Cloud Run gateway rejects 413.
// Missing direct names stay discoverable via the four internal router functions.
const oversizedTools=[
  ...ROUTER_TOOLS,
  ...Array.from({length:95},(_,i)=>({
    type:'function',name:'extended_tool_'+i,description:'Tool description '.repeat(16),
    parameters:{type:'object',properties:{
      payload:{type:'string',description:'A bounded payload for tool '+i+' '.repeat(45)},
      path:{type:'string',description:'workspace path for tool '+i+' '.repeat(12)},
    },required:['payload'],additionalProperties:false}
  })),
];
const textModeSelected=selectGeminiTextTools(oversizedTools,32*1024);
assert.ok(textModeSelected.length>ROUTER_TOOLS.length && textModeSelected.length<oversizedTools.length);
assert.deepEqual(ROUTER_TOOLS.map(x=>x.name),
  textModeSelected.slice(0,ROUTER_TOOLS.length).map(x=>x.name));
for(const maxRequestBytes of [96,64,32].map(k=>k*1024)){
  const localInstructions='Safety restrictions always apply.\nTOOLS\nYou call these directly (categorized by role):\n'+
    '- Other Built-in Tools: '+oversizedTools.map(x=>x.name).join(', ');
  const body=geminiTextEnvelope([{role:'user',content:'Inspect and test the code.'}],localInstructions,
    oversizedTools,{maxRequestBytes});
  assert.ok(Buffer.byteLength(JSON.stringify(body),'utf8')<=maxRequestBytes,'large direct inventory must fit '+maxRequestBytes);
  const policy=body.contents[0].parts[0].text;
  assert.match(policy,/mcp_catalog/);
  assert.match(policy,/mcp_call/);
  assert.doesNotMatch(policy,/- Other Built-in Tools: /,'redundant full direct inventory must be omitted');
  // The legacy prompt compactor also rewrites the heading before stripping
  // inventory text. Verify both forms remain omitted from the gateway payload.
  const reworded=localInstructions.replace('You call these directly (categorized by role):',
    'These built-in names are available through JSON text actions (categorized by role):');
  const again=geminiTextEnvelope([{role:'user',content:'Inspect and test the code.'}],
    reworded,oversizedTools,{maxRequestBytes});
  assert.doesNotMatch(again.contents[0].parts[0].text,
    /- Other Built-in Tools: /,'already-reworded direct listing must also be omitted');
  assert.ok(Buffer.byteLength(JSON.stringify(again),'utf8')<=maxRequestBytes);
}
results.push('text-only gateway advertises a bounded subset of 100 tools; omitted tools stay router-accessible');

results.push('provider-side UTF-8 byte compaction 96/64/32 KiB, local history intact, reply hint within budget');

const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'chatmcp-413-227-'));
try{
  const workspace=path.join(tmp,'workspace');await fs.mkdir(workspace);
  const apiKey='KEY_NOT_EXPORTED_227';
  const toolDocs=Array.from({length:7},(_,i)=>fakeDoc(`DOCUMENT ${i}: ${i===6?'RUBRIC FINAL': 'GUIDE'}`,65000));
  let successfulModels=0, toolCalls=0, http413Count=0;
  const outboundSizes=[];
  // Match the provider's documented smallest request budget, not an
  // incidental serialized size of a particular instruction wording.
  const gatewayCap=32*1024;
  const mockResponse = (status,body) => ({status,ok:status>=200 && status<300,
    async text(){return JSON.stringify(body);}});
  const answer=action=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(action)}]}}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:40}});
  const manager={
    secrets:[],busy:false,
    state(){return {workspace:{path:workspace},generation:1,instanceId:'413-e2e',services:{desktop:{state:'ready'},cloud:{state:'ready'},proxy:{state:'ready'}}};},
    acquireTask(){if(this.busy)return false;this.busy=true;return true;},
    releaseTask(){this.busy=false;},
    async createAgentSession(){return {
      catalog:{tools:[{name:'desktop-commander.read_file',description:'Read file',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}}],prompts:[],resources:[],resourceTemplates:[],servers:{}},
      async callTool(name,args){
        assert.equal(name,'desktop-commander.read_file');
        assert.equal(args.path,path.join(workspace,`file${toolCalls}.md`));
        const data=toolDocs[toolCalls];toolCalls++;
        return {content:[{type:'text',text:data}]};
      },async close(){}
    };}
  };
  const provider=new GatewayProvider({directory:path.join(tmp,'gateway'),bundleRoot:tmp,manager,env:{},fetchImpl:async (url,opts)=>{
    assert.match(url,/^https:\/\/test-gateway\.invalid/);
    assert.equal(opts.headers['x-goog-api-key'],apiKey);
    const body=JSON.parse(opts.body);
    assert.deepEqual(Object.keys(body),['contents'],'minimal gateway only accepts contents');
    const wire=Buffer.byteLength(opts.body,'utf8'); outboundSizes.push(wire);
    if(wire>128*1024) throw Error('BUG: oversized request was transmitted');
    // Force 413 after multiple tool results, to verify the *model-only* retry.
    if(successfulModels===7 && wire>gatewayCap){
      http413Count++;
      // First rejection is a plain-text proxy error, the second is JSON.
      return http413Count===1 ? {status:413,ok:false,async text(){return 'Request body exceeds 32 KiB';}}
        : mockResponse(413,{error:{message:'Request body exceeds gateway cap'}});
    }
    const prompt=body.contents[0].parts[0].text;
    assert.match(prompt,/OUTPUT CONTRACT FOR THIS TURN/);
    successfulModels++;
    if(successfulModels<=7){
      return mockResponse(200,answer({chatmcp_action:'tool',name:'mcp_call',arguments:{name:'desktop-commander.read_file',arguments_json:JSON.stringify({path:path.join(workspace,`file${successfulModels-1}.md`)})}}));
    }
    assert.match(prompt,/DOCUMENT 6:/);
    return mockResponse(200,answer({chatmcp_action:'final',text:'Đã kiểm tra 7 tài liệu ở bản ghi địa phương; kết quả cần tiếp tục xác thực.'}));
  }});
  await provider.load(); await provider.configure({apiBaseUrl:'https://test-gateway.invalid',protocol:'gemini',model:'test-gemini',authMode:'google-key',apiKey});
  provider.geminiDialect='text-protocol';provider.dialectConfirmed=true;
  const agent=new AgentRunner({manager,provider,taskDirectory:path.join(tmp,'tasks')});await agent.load();
  const taskId=(await agent.start({prompt:'Read seven files and summarize.'})).id;
  let task;
  for(let i=0;i<400;i++){task=agent.get(taskId);if(task.status!=='running')break; await new Promise(r=>setTimeout(r,15));}
  assert.equal(task.status,'completed',task.error);
  assert.equal(toolCalls,7,'seven actual MCP reads (no tool replay during 413 fallback)');
  assert.equal(task.toolCalls,7);
  assert.equal(successfulModels,8);
  assert.equal(http413Count,2,'both plain-text and JSON HTTP 413 responses must trigger compaction');
  const recoverySizes=outboundSizes.slice(-3);
  assert.ok(recoverySizes[0]>recoverySizes[1] && recoverySizes[1]>recoverySizes[2],
    `each model-only 413 retry must shrink the request: ${recoverySizes}`);
  assert.ok(outboundSizes.at(-1)<=gatewayCap,'the final model-only retry must fit the 32 KiB gateway cap');
  assert.ok(!JSON.stringify(task).includes(apiKey));
  assert.ok(task.events.some(e=>/HTTP 413/.test(e.message)),'timeline reports compaction');
  // Full evidence persists locally, regardless of the compacted model input.
  const journal=(await fs.readdir(path.join(tmp,'tasks'),{recursive:true})).filter(n=>n.endsWith('.jsonl'));
  let persisted='';
  const readAll=async dir=>{for(const ent of await fs.readdir(dir,{withFileTypes:true})){const location=path.join(dir,ent.name);if(ent.isDirectory())await readAll(location);else if(ent.name.endsWith('.jsonl')) persisted+=(await fs.readFile(location,'utf8'));}};
  await readAll(path.join(tmp,'tasks'));
  assert.ok(persisted.includes('DOCUMENT 0:'),'earliest full result persisted');
  assert.ok(persisted.includes('RUBRIC FINAL'),'latest full result persisted');
  const logged= persisted.split('\n').filter(Boolean).map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(entry=>entry?.type==='tool_result_full');
  assert.equal(logged.length,7,'one full journal entry per MCP call');
  assert.equal(logged[0].result.content[0].text,toolDocs[0],'full untruncated result remains on disk');
  await agent.shutdown();
  results.push(`e2e: 7 MCP reads, 8 successful model turns, ${http413Count} simulated HTTP 413 retries, local full-result journal retained`);
}finally{await fs.rm(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:60});}
for(const x of results)console.log('PASS',x);

// ---------------------------------------------------------------------------------------------------------------------------------
// P2: Adapter-side compaction & 413 retry calibration binding:
//   1. Gemini 413 fallback compacts payload into text-protocol envelope -> sets payloadCompacted=true, drops calibration so turn 2 does not re-trigger compaction.
//   2. standard-adapter.mjs compaction (direct + via AgentRunner openai-chat 400/413 context retry) -> reports sentInput & payloadCompacted=true,
//      and AgentRunner binds both carried view and calibration to sentInput rather than uncompacted modelInput or persisting sentInput to transcript.
// ---------------------------------------------------------------------------------------------------------------------------------
{
  const tmp2 = await fs.mkdtemp(path.join(os.tmpdir(), 'chatmcp-adapter-cal-'));
  try {
    // 1. Gemini 413 retry: turn 1 returns 413 on native payload, succeeds on text-protocol with high promptTokenCount (38,000 on 40k window).
    const gemWorkspace = path.join(tmp2, 'gem-ws');
    await fs.mkdir(gemWorkspace, { recursive: true });
    let gemCall = 0;
    const gemProvider = new GatewayProvider({
      directory: path.join(tmp2, 'gem-gw'),
      bundleRoot: tmp2,
      manager: { secrets: [] },
      env: {},
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        if (body.systemInstruction !== undefined) {
          return { status: 413, ok: false, async text() { return JSON.stringify({ error: { message: 'Request payload too large' } }); } };
        }
        gemCall += 1;
        const action = gemCall === 1
          ? { chatmcp_action: 'tool', name: 'mcp_call', arguments: { name: 'local.read_file', arguments_json: JSON.stringify({ path: 'a.txt' }) } }
          : { chatmcp_action: 'final', text: 'Gemini done.' };
        return {
          status: 200,
          ok: true,
          async text() {
            return JSON.stringify({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(action) }] } }],
              usageMetadata: { promptTokenCount: 38000, candidatesTokenCount: 20 },
            });
          },
        };
      },
    });
    await gemProvider.load();
    await gemProvider.configure({
      apiBaseUrl: 'https://gem-cal.invalid',
      protocol: 'gemini',
      model: 'test-gemini',
      authMode: 'google-key',
      apiKey: 'AIzaTestKeyForCalibration123456',
      contextWindowTokens: 40000,
    });
    let gemLocked = false;
    const gemManager = {
      secrets: [],
      state() { return { workspace: { path: gemWorkspace }, generation: 1, instanceId: 'gem-cal' }; },
      acquireTask() { if (gemLocked) return false; gemLocked = true; return true; },
      releaseTask() { gemLocked = false; },
      async createAgentSession() {
        return {
          catalog: { tools: [{ name: 'local.read_file', originalName: 'read_file', server: 'local', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }], prompts: [], resources: [], resourceTemplates: [], servers: {} },
          async callTool() { return { content: [{ type: 'text', text: 'small file content' }] }; },
          async close() {},
        };
      },
    };
    const gemRunner = new AgentRunner({ manager: gemManager, provider: gemProvider, taskDirectory: path.join(tmp2, 'gem-tasks') });
    await gemRunner.load();
    const gemStarted = await gemRunner.start({ prompt: 'Read a.txt and answer.' });
    const gemDone = await Promise.race([gemRunner.context.done.promise, new Promise((_, rej) => setTimeout(() => rej(new Error('gemini cal timeout')), 15000))]);
    assert.equal(gemDone.status, 'completed', gemDone.error);
    assert.equal(gemCall, 2);
    const gemCompactEvents = gemDone.events.filter((e) => e.type === 'context_compaction_skipped' || (e.type === 'context_compaction' && /Auto compact|rút gọn bản sao/.test(e.message)));
    assert.equal(gemCompactEvents.length, 0, 'Gemini 413 fallback drops calibration instead of binding 38,000 to uncompacted modelInput');
    await gemRunner.shutdown();

    // 2. Direct respondStandard unit check for sentInput and payloadCompacted
    const bigStdHistory = [
      { role: 'user', content: [{ type: 'input_text', text: 'Inspect files' }] },
      ...Array.from({ length: 10 }, (_, i) => [
        { type: 'function_call', call_id: `sc-${i}`, name: 'read_file', arguments: '{}' },
        { type: 'function_call_output', call_id: `sc-${i}`, output: `doc ${i}: ` + 'x'.repeat(2500) },
      ]).flat(),
    ];
    let stdAttempts = 0;
    const stdRes = await respondStandard({
      protocol: 'openai-chat',
      model: 'gpt-test',
      endpoint: 'https://chat-cal.invalid/v1/chat/completions',
      headers: {},
      fetch: async () => {
        stdAttempts += 1;
        if (stdAttempts === 1) {
          return { ok: false, status: 400, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ error: { message: 'This model maximum context length is 8192 tokens.', code: 'context_length_exceeded' } }) };
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Compacted ok.' } }], usage: { prompt_tokens: 3200, completion_tokens: 10 } }) };
      },
      sleep: async () => {},
      redact: (t) => t,
    }, { input: bigStdHistory, instructions: 'Be concise.', tools: [] });
    assert.equal(stdAttempts, 2);
    assert.equal(stdRes.payloadCompacted, true, 'respondStandard reports payloadCompacted=true when compactHistory modified payload');
    assert.ok(Array.isArray(stdRes.sentInput) && stdRes.sentInput.length === bigStdHistory.length);
    assert.ok(JSON.stringify(stdRes.sentInput).includes('Kết quả công cụ cũ'), 'sentInput carries the compacted stubs');

    // 3. AgentRunner -> GatewayProvider (openai-chat) context error compaction binds carried view + calibration to sentInput
    const chatWs = path.join(tmp2, 'chat-ws');
    await fs.mkdir(chatWs, { recursive: true });
    const chatBodies = [];
    let chatTurn = 0;
    let rejectedOnce = false;
    const chatProvider = new GatewayProvider({
      directory: path.join(tmp2, 'chat-gw'),
      bundleRoot: tmp2,
      manager: { secrets: [] },
      env: {},
      sleep: async () => {},
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        const bytes = Buffer.byteLength(opts.body, 'utf8');
        chatBodies.push({ bytes, messages: body.messages.length, hasStub: opts.body.includes('Kết quả công cụ cũ') });
        if (!rejectedOnce && bytes > 22000) {
          rejectedOnce = true;
          return { ok: false, status: 400, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ error: { message: 'maximum context length exceeded', code: 'context_length_exceeded' } }) };
        }
        chatTurn += 1;
        const msg = chatTurn <= 5
          ? { role: 'assistant', content: null, tool_calls: [{ id: `chat_c_${chatTurn}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `f${chatTurn}.txt` }) } }] }
          : { role: 'assistant', content: 'Chat finished cleanly.' };
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ choices: [{ finish_reason: chatTurn <= 5 ? 'tool_calls' : 'stop', message: msg }], usage: { prompt_tokens: chatTurn === 5 ? 25000 : 2000, completion_tokens: 10 } }),
        };
      },
    });
    await chatProvider.load();
    await chatProvider.configure({
      apiBaseUrl: 'https://chat-cal.invalid/v1',
      protocol: 'openai-chat',
      model: 'gpt-chat-test',
      apiKey: 'sk-chat-cal-0123456789',
      contextWindowTokens: 40000,
    });
    let chatLocked = false;
    let chatToolIdx = 0;
    const chatManager = {
      secrets: [],
      state() { return { workspace: { path: chatWs }, generation: 1, instanceId: 'chat-cal' }; },
      acquireTask() { if (chatLocked) return false; chatLocked = true; return true; },
      releaseTask() { chatLocked = false; },
      async createAgentSession() {
        return {
          catalog: { tools: [{ name: 'local.read_file', originalName: 'read_file', server: 'local', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }], prompts: [], resources: [], resourceTemplates: [], servers: {} },
          async callTool() {
            chatToolIdx += 1;
            return { content: [{ type: 'text', text: `CHAT_TOOL_${chatToolIdx}: ` + 'm'.repeat(4200) }] };
          },
          async close() {},
        };
      },
    };
    const chatTaskDir = path.join(tmp2, 'chat-tasks');
    const chatRunner = new AgentRunner({ manager: chatManager, provider: chatProvider, taskDirectory: chatTaskDir });
    await chatRunner.load();
    const chatStarted = await chatRunner.start({ prompt: 'Read four files via chat completions.' });
    const chatDone = await Promise.race([chatRunner.context.done.promise, new Promise((_, rej) => setTimeout(() => rej(new Error('chat cal timeout')), 15000))]);
    assert.equal(chatDone.status, 'completed', chatDone.error);
    assert.equal(rejectedOnce, true, '400 context error triggered standard-adapter compaction');
    assert.ok(chatBodies.at(-1).hasStub, 'turn after standard-adapter compaction preserves compacted sentInput view instead of resending raw 18 KiB outputs');
    const chatTranscript = await fs.readFile(path.join(chatTaskDir, chatStarted.id, 'transcript.jsonl'), 'utf8');
    assert.ok(!chatTranscript.includes('"sentInput"') && !chatTranscript.includes('"payloadCompacted"'), 'adapter compaction metadata is stripped before transcript persistence');
    assert.ok(chatTranscript.includes('CHAT_TOOL_1:'), 'original full tool result stays in transcript');
    await chatRunner.shutdown();
    console.log('PASS P2 adapter compaction calibration: Gemini 413 drops stale calibration; standard-adapter aligns sentInput view & calibration');
  } finally {
    await fs.rm(tmp2, { recursive: true, force: true, maxRetries: 10, retryDelay: 60 });
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Follow-up review #1: Gemini text-protocol must read `compacted` directly from the payload builder (not `sourceContextBytes > wireBytes`),
// so truncation when tools + wrapper push wireBytes >= sourceContextBytes still sets payloadCompacted=true and drops calibration.
// ---------------------------------------------------------------------------------------------------------------------------------
{
  const tmp3 = await fs.mkdtemp(path.join(os.tmpdir(), 'chatmcp-gem-text-compacted-'));
  try {
    const schemaTools = [
      ...ROUTER_TOOLS,
      ...Array.from({ length: 28 }, (_, i) => ({
        name: `extra_tool_${i}`,
        description: `Helper schema ${i}: ` + 'd'.repeat(750),
        parameters: { type: 'object', properties: { target: { type: 'string', description: 'p'.repeat(120) } } },
      })),
    ];
    const smallFitInput = [{ role: 'user', content: [{ type: 'input_text', text: 'short prompt' }] }];
    const packedInput = [
      { role: 'user', content: [{ type: 'input_text', text: 'Inspect files step by step.' }] },
      ...Array.from({ length: 4 }, (_, i) => [
        { type: 'function_call', call_id: `tc-${i}`, name: 'mcp_call', arguments: JSON.stringify({ step: i }) },
        { type: 'function_call_output', call_id: `tc-${i}`, output: `DOC_${i}_` + 'k'.repeat(7000) },
      ]).flat(),
      { type: 'function_call', call_id: 'tc-big', name: 'mcp_call', arguments: JSON.stringify({ step: 99 }) },
      { type: 'function_call_output', call_id: 'tc-big', output: 'TAIL_BIG_' + 'z'.repeat(45500) },
    ];
    const shortInstr = 'Be accurate.';
    const packedSourceBytes = Buffer.byteLength(JSON.stringify(packedInput), 'utf8') + Buffer.byteLength(shortInstr, 'utf8');
    const directFitBuilt = buildGeminiTextEnvelope(smallFitInput, shortInstr, schemaTools, { maxRequestBytes: 96 * 1024 });
    assert.equal(directFitBuilt.compacted, false, 'buildGeminiTextEnvelope reports compacted=false when envelope fits within budget');
    assert.deepEqual(directFitBuilt.body, geminiTextEnvelope(smallFitInput, shortInstr, schemaTools, { maxRequestBytes: 96 * 1024 }));
    const directCompactBuilt = buildGeminiTextEnvelope(packedInput, shortInstr, schemaTools, { maxRequestBytes: 96 * 1024 });
    assert.equal(directCompactBuilt.compacted, true, 'buildGeminiTextEnvelope reports compacted=true when transcript exceeds budget');
    assert.deepEqual(directCompactBuilt.body, geminiTextEnvelope(packedInput, shortInstr, schemaTools, { maxRequestBytes: 96 * 1024 }));
    const seenWires = [];
    let gemTextCall = 0;
    const tpProvider = new GatewayProvider({
      directory: path.join(tmp3, 'gw'),
      bundleRoot: tmp3,
      manager: { secrets: [] },
      env: {},
      fetchImpl: async (_url, opts) => {
        const parsed = JSON.parse(opts.body);
        if (parsed.systemInstruction !== undefined || parsed.tools !== undefined) {
          return { status: 400, ok: false, async text() { return JSON.stringify({ error: { message: 'unsupported request field' } }); } };
        }
        seenWires.push({ bytes: Buffer.byteLength(opts.body, 'utf8'), text: parsed.contents?.[0]?.parts?.[0]?.text ?? '' });
        gemTextCall += 1;
        return {
          status: 200,
          ok: true,
          async text() {
            return JSON.stringify({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ chatmcp_action: 'final', text: `ok-${gemTextCall}` }) }] } }],
              usageMetadata: { promptTokenCount: 38000, candidatesTokenCount: 15 },
            });
          },
        };
      },
    });
    await tpProvider.load();
    await tpProvider.configure({
      apiBaseUrl: 'https://gem-text-cal.invalid',
      protocol: 'gemini',
      model: 'test-gemini-text',
      authMode: 'google-key',
      apiKey: 'AIzaTestTextProtocolKey123456',
      contextWindowTokens: 40000,
    });
    // First uncompacted call discovers text-protocol cleanly (no 413, fits within 96 KiB)
    const fitRes = await tpProvider.respond({ input: smallFitInput, instructions: shortInstr, tools: schemaTools });
    assert.notEqual(fitRes.payloadCompacted, true, 'fitting text-protocol payload must not be marked payloadCompacted');

    // Second call is already in text-protocol (no 413 retry); tools (~23.5 KiB) + packedInput (~74 KiB) exceeds 96 KiB
    // so geminiTextEnvelope compacts it to a wire payload that is STILL larger than sourceContextBytes.
    const compactedRes = await tpProvider.respond({ input: packedInput, instructions: shortInstr, tools: schemaTools });
    const wireBytes = seenWires.at(-1).bytes;
    assert.ok(seenWires.at(-1).text.includes('CONTEXT COMPACTION:'), 'premise: text-protocol envelope was actually compacted');
    assert.ok(wireBytes >= packedSourceBytes, `premise: wireBytes (${wireBytes}) >= sourceContextBytes (${packedSourceBytes}) so byte-comparison heuristic fails`);
    assert.equal(compactedRes.payloadCompacted, true, 'Gemini text-protocol sets payloadCompacted=true directly from payload builder even when wireBytes >= sourceContextBytes');

    // Full AgentRunner -> GatewayProvider path: already in text-protocol (no 413 on truncated turn),
    // receives promptTokenCount=115000 on 128k window, must drop calibration so next turn skips unwanted compaction.
    const runnerWs = path.join(tmp3, 'ws');
    await fs.mkdir(runnerWs, { recursive: true });
    let runnerTurn = 0;
    let runnerToolIdx = 0;
    const outputs = [
      'SMALL_0_' + 'a'.repeat(500),
      ...Array.from({ length: 4 }, (_, i) => `MID_${i}_` + 'b'.repeat(7000)),
      'LARGE_FINAL_' + 'c'.repeat(45500),
      'TAIL_SMALL_OK',
    ];
    const runnerWires = [];
    const runnerProvider = new GatewayProvider({
      directory: path.join(tmp3, 'runner-gw'),
      bundleRoot: tmp3,
      manager: { secrets: [] },
      env: {},
      fetchImpl: async (_url, opts) => {
        const parsed = JSON.parse(opts.body);
        if (parsed.systemInstruction !== undefined || parsed.tools !== undefined) {
          return { status: 400, ok: false, async text() { return JSON.stringify({ error: { message: 'unsupported request field' } }); } };
        }
        runnerTurn += 1;
        const text = parsed.contents?.[0]?.parts?.[0]?.text ?? '';
        const compactedHere = text.includes('CONTEXT COMPACTION:');
        runnerWires.push({ turn: runnerTurn, bytes: Buffer.byteLength(opts.body, 'utf8'), compactedHere, text });
        const nextAction = runnerTurn <= outputs.length
          ? { chatmcp_action: 'tool', name: 'mcp_call', arguments: { name: 'local.read_file', arguments_json: JSON.stringify({ path: `f${runnerTurn}.txt` }) } }
          : { chatmcp_action: 'final', text: 'Done after compacted text-protocol turn.' };
        return {
          status: 200,
          ok: true,
          async text() {
            return JSON.stringify({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(nextAction) }] } }],
              usageMetadata: { promptTokenCount: compactedHere ? 115000 : 2500, candidatesTokenCount: 20 },
            });
          },
        };
      },
    });
    await runnerProvider.load();
    await runnerProvider.configure({
      apiBaseUrl: 'https://gem-runner-text.invalid',
      protocol: 'gemini',
      model: 'test-gemini-runner',
      authMode: 'google-key',
      apiKey: 'AIzaTestRunnerTextKey123456',
      contextWindowTokens: 128000,
    });
    let runnerLocked = false;
    const runnerManager = {
      secrets: [],
      state() { return { workspace: { path: runnerWs }, generation: 1, instanceId: 'gem-text-runner' }; },
      acquireTask() { if (runnerLocked) return false; runnerLocked = true; return true; },
      releaseTask() { runnerLocked = false; },
      async createAgentSession() {
        return {
          catalog: {
            tools: [
              { name: 'local.read_file', originalName: 'read_file', server: 'local', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
              ...Array.from({ length: 24 }, (_, i) => ({
                name: `local.helper_${i}`,
                originalName: `helper_${i}`,
                server: 'local',
                description: `Tool schema padding ${i}: ` + 'x'.repeat(700),
                inputSchema: { type: 'object', properties: { p: { type: 'string', description: 'y'.repeat(100) } } },
              })),
            ],
            prompts: [],
            resources: [],
            resourceTemplates: [],
            servers: {},
          },
          async callTool() {
            const text = outputs[runnerToolIdx] ?? 'ok';
            runnerToolIdx += 1;
            return { content: [{ type: 'text', text }] };
          },
          async close() {},
        };
      },
    };
    const runner = new AgentRunner({ manager: runnerManager, provider: runnerProvider, taskDirectory: path.join(tmp3, 'tasks') });
    await runner.load();
    await runner.start({ prompt: 'Read files in text-protocol mode.', maxSteps: 12 });
    const runnerDone = await Promise.race([runner.context.done.promise, new Promise((_, rej) => setTimeout(() => rej(new Error('gem text runner timeout')), 20000))]);
    assert.equal(runnerDone.status, 'completed', runnerDone.error);
    const firstCompactIdx = runnerWires.findIndex((w) => w.compactedHere);
    assert.ok(firstCompactIdx >= 0 && firstCompactIdx < runnerWires.length - 1, 'at least one turn compacted in text-protocol and ran another turn afterwards');
    const spuriousCompact = runnerDone.events.filter((e) => e.type === 'context_compaction_skipped' || (e.type === 'context_compaction' && /Auto compact|rút gọn bản sao/.test(e.message)));
    assert.equal(spuriousCompact.length, 0, 'AgentRunner must drop 115,000 calibration after text-protocol compaction instead of triggering spurious compaction on the next turn');
    await runner.shutdown();
    console.log('PASS follow-up #1: Gemini text-protocol reads compaction flag from payload builder and drops calibration');
  } finally {
    await fs.rm(tmp3, { recursive: true, force: true, maxRetries: 10, retryDelay: 60 });
  }
}
