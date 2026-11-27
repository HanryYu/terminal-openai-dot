import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BrowserMainSender,SendOutcomeUnknownError,composerTextReader,composerTextMatches,composerHasAttachments} from '../src/browser-main-send.js';
const url='https://chatgpt.com/dots/dot~owner';
function fake(opts:{duplicate?:boolean;draft?:boolean;clickFails?:boolean;urlChanged?:boolean;editAfterFill?:boolean;fillFails?:boolean}={}){
 const calls:string[]=[];let value=opts.draft?'existing':'';let clickCount=0;let evalCount=0;const history:any[]=[{id:'old',account_user_id:'self',content:{text:'hello'}}];
 const runner=async(args:string[])=>{const cmd=args[0]==='ls'?'ls':args.includes('--')?args[args.indexOf('--')+1]:'done';calls.push(cmd);
  if(cmd==='done')return '{}';
  if(cmd==='ls')return JSON.stringify({browsers:[{key:'browser',tabs:[{id:2,url},...(opts.duplicate?[{id:3,url}]:[])]}]});
  if(cmd==='eval'){evalCount++;if(opts.editAfterFill&&evalCount===3)value='changed by user';const script=args.at(-1)!;let expected: string|null=null;const m=script.match(/, expected=(.*?);const norm=/);if(m)expected=JSON.parse(m[1]);return JSON.stringify(JSON.stringify({valid:!(opts.urlChanged&&evalCount===1),empty:!value,matches:expected!==null&&value===expected}));}
  if(cmd==='fill'){if(opts.fillFails)throw Error('secret message: '+args.at(-1));value=args.at(-1)!;return '{}'}
  if(cmd==='click'){clickCount++;if(opts.clickFails)throw Error('private command with message');return '{}'}throw Error('unexpected')};
 return {runner,calls,history,get clickCount(){return clickCount},add(text='hello'){history.push({id:'new',account_user_id:'self',content:{text}})}};
}
test('sends once after empty composer checks and confirms a new exact self message',async()=>{
 const f=fake();const sender=new BrowserMainSender(url,{runner:f.runner,timeoutMs:50,pollMs:1});let reads=0;
 const msg=await sender.send('hello',{selfAccountUserId:'self',loadHistory:async()=>{if(++reads===2)f.add();return f.history}});
 assert.equal(msg.id,'new');assert.equal(f.clickCount,1);assert.deepEqual(f.calls,['ls','eval','eval','fill','eval','click','done']);
});
test('never overwrites a draft and rejects ambiguous targets',async()=>{
 for(const options of [{draft:true},{duplicate:true}]){const f=fake(options);const sender=new BrowserMainSender(url,{runner:f.runner});await assert.rejects(sender.send('hello',{selfAccountUserId:'self',loadHistory:async()=>f.history}));assert.equal(f.calls.includes('fill'),false);assert.equal(f.clickCount,0)}
});
test('click failure can still be confirmed; uncertain outcome blocks retry until reconciliation',async()=>{
 const f=fake({clickFails:true});const sender=new BrowserMainSender(url,{runner:f.runner,timeoutMs:2,pollMs:1});const opts={selfAccountUserId:'self',loadHistory:async()=>f.history};
 await assert.rejects(sender.send('hello',opts),SendOutcomeUnknownError);await assert.rejects(sender.send('hello',opts),SendOutcomeUnknownError);assert.equal(f.clickCount,1);
 assert.equal(await sender.reconcile(opts),null);f.add();assert.equal((await sender.reconcile(opts))?.id,'new');
});
test('click error with already accepted message is confirmed without retry',async()=>{
 const f=fake({clickFails:true});const sender=new BrowserMainSender(url,{runner:f.runner,timeoutMs:50,pollMs:1});let reads=0;
 const result=await sender.send('hello',{selfAccountUserId:'self',loadHistory:async()=>{if(++reads===2)f.add();return f.history}});assert.equal(result.id,'new');assert.equal(f.clickCount,1);
});


test('navigation or user edits prevent sending and errors never expose message text',async()=>{
 const secret='private body never log';
 for(const opts of [{urlChanged:true},{editAfterFill:true},{fillFails:true}]){
  const f=fake(opts);const sender=new BrowserMainSender(url,{runner:f.runner});
  await assert.rejects(sender.send(secret,{selfAccountUserId:'self',loadHistory:async()=>f.history}),(error:unknown)=>error instanceof Error&&!error.message.includes(secret));
  assert.equal(f.clickCount,0);
 }
});


test('DOM text reader preserves paragraph, hard-break, empty-line and whitespace semantics',()=>{
 const read=Function(`return ${composerTextReader}`)() as (node:unknown)=>string;
 const text=(value:string)=>({nodeType:3,nodeValue:value});
 const el=(tagName:string,...childNodes:unknown[])=>({nodeType:1,tagName,childNodes});
 const br=()=>el('BR');
 assert.equal(read(el('DIV',el('P',text('第一行')),el('P',text('第二行')))),'第一行\n第二行');
 assert.equal(read(el('DIV',el('P',text('a')),el('P',br()),el('P',text('b  ')))),'a\n\nb  ');
 assert.equal(read(el('DIV',el('P',text('a'),br(),text('b')))),'a\nb');
 assert.equal(read(el('DIV',el('P',br()))),'');
 assert.equal(read(el('DIV',el('P',text('a')),el('P',br()))),'a\n');
});


test('DOM comparison preserves spaces and permits browser space encoding',()=>{
 const matches=Function(`return ${composerTextMatches}`)() as (a:string,b:string)=>boolean;
 assert.equal(matches('a\u00a0 ','a  '),true);
 assert.equal(matches('a ', 'a  '),false);
 assert.equal(matches('a\u00a0','a\t'),false);
 assert.equal(matches('a ', 'a\u00a0'),false);
 assert.equal(matches('😀\u00a0x','😀 x'),true);
});


test('attachment detection checks visible outer composer and falls back to editor',()=>{
 const has=Function(`return ${composerHasAttachments}`)() as (node:unknown)=>boolean;
 const hidden={getClientRects:()=>[]},visible={getClientRects:()=>[{}]};
 const outer={querySelectorAll:(selector:string)=>selector==='input[type=file]'?[]:[hidden,visible]};
 assert.equal(has({closest:()=>outer}),true);
 assert.equal(has({closest:()=>null,querySelectorAll:()=>[hidden]}),false);
 assert.equal(has({closest:()=>null,querySelectorAll:(selector:string)=>selector==='input[type=file]'?[{files:[{}]}]:[]}),true);
});

test('inspection reports sanitized failure phase',async()=>{
 const failingList=new BrowserMainSender(url,{runner:async()=>{throw Error('private data')}});
 assert.deepEqual(await failingList.inspect(),{available:false,reason:'Could not list browser tabs'});
 const f=fake();const failingEval=new BrowserMainSender(url,{runner:async args=>{if(args.includes('eval'))throw Error('private data');return f.runner(args)}});
 assert.deepEqual(await failingEval.inspect(),{available:false,reason:'Could not inspect Dot page'});
 const duplicate=new BrowserMainSender(url,{runner:fake({duplicate:true}).runner});
 assert.deepEqual(await duplicate.inspect(),{available:false,reason:'Multiple matching Dot tabs'});
});
