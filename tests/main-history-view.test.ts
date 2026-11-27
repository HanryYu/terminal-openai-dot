import test from 'node:test';
import assert from 'node:assert/strict';
import {roomRows,mergeRoomRows} from '../src/main-history-view.js';
import {initialView} from '../src/state.js';
test('room timeline handles user text and visible assistant groups, excluding analysis and tool arguments',()=>{
 const rows=roomRows([{id:'u',role:'user',content:{text:'Question'}},{id:'a',role:'assistant',raw_messages:[
  {author:{role:'assistant'},channel:'analysis',content:{content_type:'text',parts:['hidden']}},
  {author:{role:'assistant'},recipient:'tool',content:{content_type:'text',parts:['arguments']}},
  {author:{role:'assistant'},channel:'final',content:{content_type:'text',parts:['Answer']}},
 ]}]);
 assert.deepEqual(rows.map(row=>row.text),['Question','Answer']);
 const merged=mergeRoomRows({...initialView,rows},[{id:'a',role:'assistant',raw_messages:[{author:{role:'assistant'},content:{content_type:'text',parts:['Completed answer']}}]}]);
 assert.equal(merged.rows.length,2);assert.equal(merged.rows[1]!.text,'Completed answer');
});

test('interleaved pages and polls stay chronological and ignore stale duplicate group updates',()=>{
 const user=(id:string,at:string)=>({id,role:'user',account_user_id:'self',created_at:at,updated_at:at,content:{text:id}});
 const group=(text:string,updated_at:string)=>({id:'a',role:'user',created_at:'2026-01-01T00:00:02Z',updated_at,raw_messages:[{id:'raw',author:{role:'assistant'},recipient:'all',channel:'final',content:{content_type:'text',parts:[text]}}]});
 const context={selfAccountUserId:'self',assistantAccountUserIds:['dot']};
 let view=mergeRoomRows(initialView,[user('u3','2026-01-01T00:00:03Z')],context);
 view=mergeRoomRows(view,[user('u1','2026-01-01T00:00:01Z'),group('partial','2026-01-01T00:00:04Z')],context);
 view=mergeRoomRows(view,[group('complete','2026-01-01T00:00:05Z'),user('u3','2026-01-01T00:00:03Z')],context);
 view=mergeRoomRows(view,[group('stale','2026-01-01T00:00:04Z')],context);
 assert.deepEqual(view.rows.map(row=>[row.kind,row.text]),[['you','u1'],['assistant','complete'],['you','u3']]);
 assert.equal(view.rows[1]?.createdAt,'2026-01-01T00:00:02Z');
 assert.equal(view.rows[1]?.updatedAt,'2026-01-01T00:00:05Z');
});

test('private messages and tool content never enter the rendered timeline',()=>{
 const raw=(extra:any)=>({author:{role:'assistant'},recipient:'all',content:{content_type:'text',parts:['secret']},...extra});
 const rows=roomRows([{id:'a',role:'user',raw_messages:[
  raw({channel:'analysis'}),raw({metadata:{is_hidden:true}}),raw({metadata:{hidden:true}}),
  raw({metadata:{is_visually_hidden_from_conversation:true}}),raw({recipient:'python'}),
  raw({author:{role:'tool'}}),raw({content:{content_type:'code',parts:['tool arguments']}}),
  raw({content:{content_type:'multimodal_text',parts:['visible',{type:'image',asset_pointer:'private pointer'}]}}),
 ]},{id:'hidden',role:'user',metadata:{is_hidden:true},content:{text:'private'}},
 {id:'tool',role:'tool',content:{text:'raw payload'}}]);
 assert.deepEqual(rows.map(row=>row.text),['visible']);
 assert.equal(rows[0]?.kind,'assistant');
});

test('explicit deletion removes the message without treating absent pages as deletions',()=>{
 const msg={id:'u',role:'user',created_at:'2026-01-01T00:00:01Z',updated_at:'2026-01-01T00:00:02Z',content:{text:'old'}};
 let view=mergeRoomRows(initialView,[msg]);
 view=mergeRoomRows(view,[]);assert.equal(view.rows.length,1);
 view=mergeRoomRows(view,[{id:'u',deleted_at:'2026-01-01T00:00:03Z',updated_at:'2026-01-01T00:00:03Z'}]);
 assert.equal(view.rows.length,0);
 view=mergeRoomRows(view,[msg]);assert.equal(view.rows.length,0);
 view=mergeRoomRows(view,[{...msg,updated_at:'2026-01-01T00:00:04Z',content:{text:'restored'}}]);
 assert.equal(view.rows[0]?.text,'restored');
});

test('Calpico user-role messages use verified sender identities, never guessing unknown authors',()=>{
 const context={selfAccountUserId:'self',assistantAccountUserIds:['dot-a','dot-b']};
 const item=(id:string,author:string)=>({id,role:'user',account_user_id:author,content:{text:id}});
 const rows=roomRows([item('question','self'),item('answer','dot-a'),item('answer-2','dot-b'),item('other','stranger'),item('missing','')],context);
 assert.deepEqual(rows.map(({kind,text})=>[kind,text]),[['you','question'],['assistant','answer'],['assistant','answer-2'],['participant','other'],['participant','missing']]);
 assert.equal(roomRows([item('unknown','stranger')])[0]?.kind,'participant');
 assert.equal(roomRows([item('same','self')],{selfAccountUserId:'self',assistantAccountUserIds:['self']})[0]?.kind,'you');
});

test('sender identity applies to revisions and analysis or deleted messages stay hidden',()=>{
 const context={selfAccountUserId:'self',assistantAccountUserIds:['dot']};
 const msg={id:'a',role:'user',account_user_id:'dot',content:{text:'answer'},updated_at:'2026-01-01T00:00:02Z'};
 let view=mergeRoomRows(initialView,[msg,{...msg,id:'analysis',channel:'analysis'}],context);
 assert.deepEqual(view.rows.map(row=>[row.kind,row.text]),[['assistant','answer']]);
 view=mergeRoomRows(view,[{...msg,content:{text:'revised'},updated_at:'2026-01-01T00:00:03Z'}],context);
 view=mergeRoomRows(view,[msg],context);assert.equal(view.rows[0]?.text,'revised');
 view=mergeRoomRows(view,[{id:'a',is_deleted:true,updated_at:'2026-01-01T00:00:04Z'}],context);
 view=mergeRoomRows(view,[msg],context);assert.equal(view.rows.length,0);
});
