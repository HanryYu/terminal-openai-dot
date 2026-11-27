import test from 'node:test';
import assert from 'node:assert/strict';
import {ingest,initialView,approvalResponse,safeText,type View} from '../src/state.js';
test('stream chunks converge to canonical completed item without duplicates',()=>{
 let v:View={...initialView,threadId:'t'};
 for(const delta of ['你','好'])v=ingest(v,{method:'item/agentMessage/delta',params:{threadId:'t',turnId:'a',itemId:'b',delta}});
 v=ingest(v,{method:'item/completed',params:{threadId:'t',turnId:'a',item:{id:'b',type:'agentMessage',text:'你好！'}}});
 assert.equal(v.rows.length,1);assert.equal(v.rows[0]?.text,'你好！');
 assert.equal(ingest(v,{method:'item/agentMessage/delta',params:{threadId:'other',turnId:'a',itemId:'b',delta:'wrong'}}),v);
});
test('authorization is explicit, turn scoped, and unknown/URL requests cannot be accepted',()=>{
 assert.deepEqual(approvalResponse({method:'item/commandExecution/requestApproval'},false),{decision:'decline'});
 assert.deepEqual(approvalResponse({method:'item/permissions/requestApproval',params:{permissions:{network:{enabled:true}}}},true),{permissions:{network:{enabled:true}},scope:'turn'});
 assert.throws(()=>approvalResponse({method:'mcpServer/elicitation/request'},true));
 assert.throws(()=>approvalResponse({method:'item/tool/call'},true));
});
test('remote text cannot emit terminal control sequences',()=>{
 assert.equal(safeText('\x1b[2Jhello\x07\x1b]52;clipboard;secret\x07'),'hello');
});

test('malformed question answers cannot clear a pending request',async()=>{
 const {validateAnswer}=await import('../src/state.js');
 const req={method:'item/tool/requestUserInput',params:{questions:[{id:'q'}]}};
 assert.throws(()=>validateAnswer(req,{answers:{}}));
 assert.throws(()=>validateAnswer(req,{answers:{q:{answers:[5]}}}));
 assert.doesNotThrow(()=>validateAnswer(req,{answers:{q:{answers:['Yes']}}}));
 assert.throws(()=>validateAnswer({method:'mcpServer/elicitation/request',params:{mode:'url'}},{action:'accept'}));
});

test('history pages preserve chronological order and deduplicate overlaps',async()=>{
 const {hydrateTurns,prependHistory}=await import('../src/state.js');
 const turn=(id:string,text:string)=>({id,items:[{id:'item',type:'agentMessage',text}]});
 const current=hydrateTurns([turn('2','newer version'),turn('3','latest')],'t');
 const older=hydrateTurns([turn('1','oldest'),turn('2','stale overlap')],'t');
 const merged=prependHistory(current,older.rows);
 assert.deepEqual(merged.rows.map(x=>x.text),['oldest','newer version','latest']);
 assert.deepEqual(prependHistory(merged,older.rows).rows,merged.rows);
});
