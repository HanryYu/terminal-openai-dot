import {test} from 'node:test';import assert from 'node:assert/strict';
import {RexPanelManager} from '../src/rex-panel.js';
const parent='block:00000000-0000-0000-0000-000000000001',child='block:00000000-0000-0000-0000-000000000002';
function fixture(){const calls:string[][]=[];let exists=false;const runner=async(args:string[])=>{calls.push(args);if(args[0]==='block'&&args[1]==='inspect')return JSON.stringify({session_id:'session:demo',block:{block_id:args[2],window_id:'window:demo'}});if(args[0]==='block'&&args[1]==='ls')return JSON.stringify({blocks:exists?[{block_id:child}]:[]});if(args[0]==='split'){exists=true;return JSON.stringify({block_ids:[child]})}if(args[0]==='block'&&args[1]==='close'){exists=false;return '{}'}return '{}'};return {calls,runner,disappear(){exists=false}}}
test('opens one owned 2:1 pane, focuses and sends only targeted keys',async()=>{
 const f=fixture(),m=new RexPanelManager({parentBlock:parent,runner:f.runner,projectDir:'/tmp/demo',dotUrl:'https://chatgpt.com/dots/example',lang:'zh'});
 assert.equal((await m.open()).opened,true);assert.equal((await m.open()).opened,true);assert.equal(f.calls.filter(c=>c[0]==='split').length,1);
 const split=f.calls.find(c=>c[0]==='split')!;assert.deepEqual(split.slice(0,12),['split','-b',parent,'--split=right','--ratio','33','--focus=false','--label','Dot-Panel','--json','--shell=none','-c']);assert.ok(split.includes('--parent-block'));assert.ok(split.includes('--dot'));
 const resize=f.calls.find(c=>c[0]==='api')!;assert.equal(resize[4],'session.resize_pane');assert.deepEqual(JSON.parse(resize[5]),{session_id:'session:demo',direction:'horizontal',before_block_id:parent,after_block_id:child,ratio:2/3});
 assert.equal(await m.focus(),true);assert.equal(await m.selectTab('routines'),true);assert.equal(await m.refresh(),true);assert.ok(f.calls.some(c=>c.join(' ')==='send-key -b '+child+' f2'));await m.close();assert.ok(f.calls.some(c=>c.join(' ')==='block close '+child));assert.equal(m.isOpen,false);
});
test('no Rex or child panel never invokes Rex',async()=>{
 for(const options of [{env:{}},{parentBlock:parent,panelProcess:true}]){const f=fixture(),m=new RexPanelManager({...options,runner:f.runner});assert.equal((await m.open()).opened,false);assert.equal(f.calls.length,0)}
});
test('a manually closed child reopens on one toggle',async()=>{
 const f=fixture(),m=new RexPanelManager({parentBlock:parent,runner:f.runner});await m.open();f.disappear();assert.equal((await m.toggle()).opened,true);assert.equal(f.calls.filter(c=>c[0]==='split').length,2);await m.close();
});
test('close during creation closes the newly returned owned pane',async()=>{
 const f=fixture();let resolveSplit!:(v:string)=>void;let notifySplit!:()=>void;const splitStarted=new Promise<void>(r=>{notifySplit=r});
 const runner=async(args:string[])=>{if(args[0]==='split'){notifySplit();return new Promise<string>(r=>{resolveSplit=r})}return f.runner(args)};
 const m=new RexPanelManager({parentBlock:parent,runner});const opening=m.open();await splitStarted;const closing=m.close();resolveSplit(JSON.stringify({block_ids:[child]}));assert.equal((await opening).opened,false);await closing;assert.ok(f.calls.some(c=>c.join(' ')==='block close '+child));assert.equal(m.isOpen,false);
});
test('uncertain creation never retries or closes an unverified pane',async()=>{
 const f=fixture();let attempts=0;const m=new RexPanelManager({parentBlock:parent,runner:async args=>{if(args[0]==='split'){attempts++;throw Error('timeout')}return f.runner(args)}});
 assert.match((await m.open()).reason!,/unknown/);assert.match((await m.open()).reason!,/unknown/);await m.close();assert.equal(attempts,1);assert.equal(f.calls.some(c=>c[1]==='close'),false);
});
test('reattaches to exact saved Dot-Panel block after reload without duplicating split',async()=>{
 const calls:string[][]=[];let panelExists=true;const changes:(string|undefined)[]=[];
 const runner=async(args:string[])=>{
  calls.push(args);
  if(args[0]==='block'&&args[1]==='inspect'){
   if(args[2]===parent)return JSON.stringify({session_id:'session:demo',block:{block_id:parent,window_id:'window:demo',label:'shell'}});
   if(args[2]===child&&panelExists)return JSON.stringify({session_id:'session:demo',block:{block_id:child,window_id:'window:demo',label:'Dot-Panel'}});
   throw Error('not found');
  }
  if(args[0]==='block'&&args[1]==='call'&&args[6]==='process'){
   return JSON.stringify({foreground:{pid:123,name:'node',script:'/Users/demo/.local/bin/openai-dot'}});
  }
  if(args[0]==='block'&&args[1]==='ls')return JSON.stringify({blocks:panelExists?[{block_id:child}]:[]});
  if(args[0]==='block'&&args[1]==='close'){panelExists=false;return '{}';}
  return '{}';
 };
 const m=new RexPanelManager({parentBlock:parent,initialPanelBlock:child,runner,onPaneChange:id=>changes.push(id),reattachPollMs:5,reattachTimeoutMs:30});
 const res=await m.open();
 assert.equal(res.opened,true);assert.equal(res.reattached,true);
 assert.equal(m.paneId,child);assert.deepEqual(changes,[child]);
 assert.equal(calls.filter(c=>c[0]==='split').length,0);
 assert.equal(await m.focus(),true);
 await m.close();assert.equal(m.isOpen,false);assert.deepEqual(changes,[child,undefined]);
});
test('waits briefly while restored panel boots from shell then reattaches',async()=>{
 let processCalls=0;
 const runner=async(args:string[])=>{
  if(args[0]==='block'&&args[1]==='inspect'){
   return JSON.stringify({session_id:'session:demo',block:{block_id:args[2],window_id:'window:demo',label:args[2]===child?'Dot-Panel':'shell'}});
  }
  if(args[0]==='block'&&args[1]==='call'&&args[6]==='process'){
   processCalls++;
   if(processCalls<2)return JSON.stringify({foreground:{pid:10,name:'zsh',argv0:'-zsh'}});
   return JSON.stringify({foreground:{pid:11,name:'node',script:'/Users/demo/.local/bin/openai-dot'}});
  }
  return '{}';
 };
 const m=new RexPanelManager({parentBlock:parent,initialPanelBlock:child,runner,reattachPollMs:5,reattachTimeoutMs:200});
 const res=await m.open();
 assert.equal(res.opened,true);assert.equal(res.reattached,true);assert.equal(processCalls,2);
});
test('replaces saved Dot-Panel block that fell back to an idle shell after reload',async()=>{
 const replaced='block:00000000-0000-0000-0000-000000000003';
 const calls:string[][]=[];
 const runner=async(args:string[])=>{
  calls.push(args);
  if(args[0]==='block'&&args[1]==='inspect'){
   return JSON.stringify({session_id:'session:demo',block:{block_id:args[2],window_id:'window:demo',label:args[2]===child?'Dot-Panel':'shell'}});
  }
  if(args[0]==='block'&&args[1]==='call'&&args[6]==='process'){
   return JSON.stringify({foreground:{pid:10,name:'zsh',argv0:'-zsh'}});
  }
  if(args[0]==='split')return JSON.stringify({block_ids:[replaced]});
  return '{}';
 };
 const m=new RexPanelManager({parentBlock:parent,initialPanelBlock:child,runner,projectDir:'/tmp/demo',reattachPollMs:5,reattachTimeoutMs:15});
 const res=await m.open();
 assert.equal(res.opened,true);assert.equal(res.reattached,undefined);
 assert.equal(m.paneId,replaced);
 assert.ok(calls.some(c=>c.join(' ')==='block close '+child));
 assert.equal(calls.filter(c=>c[0]==='split').length,1);
});
test('never adopts or closes saved block if user started another program in it',async()=>{
 const replacement='block:00000000-0000-0000-0000-000000000004';
 const calls:string[][]=[];
 const runner=async(args:string[])=>{
  calls.push(args);
  if(args[0]==='block'&&args[1]==='inspect'){
   return JSON.stringify({session_id:'session:demo',block:{block_id:args[2],window_id:'window:demo',label:args[2]===child?'Dot-Panel':'shell'}});
  }
  if(args[0]==='block'&&args[1]==='call'&&args[6]==='process'){
   return JSON.stringify({foreground:{pid:99,name:'vim',argv0:'vim'}});
  }
  if(args[0]==='split')return JSON.stringify({block_ids:[replacement]});
  return '{}';
 };
 const m=new RexPanelManager({parentBlock:parent,initialPanelBlock:child,runner,projectDir:'/tmp/demo',reattachPollMs:5,reattachTimeoutMs:20});
 const res=await m.open();
 assert.equal(res.opened,true);assert.equal(m.paneId,replacement);
 assert.equal(calls.some(c=>c.join(' ')==='block close '+child),false);
});
