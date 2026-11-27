// Only server-provided summaries are displayed. No hidden reasoning is reconstructed.
export type Row = {id:string; kind:string; text:string; status?:string; createdAt?:string|number; updatedAt?:string|number};
export type View = {rows:Row[]; status:string; turnId?:string; threadId?:string; roomTombstones?:Record<string,string|number|null>};
export const initialView: View = {rows:[],status:'Ready'};
export function safeText(value:unknown):string {
  return String(value ?? '').replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|$))/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
}
export function putRow(v:View,row:Row):View {
  const i=v.rows.findIndex(x=>x.id===row.id);
  return {...v,rows:i<0?[...v.rows,row]:v.rows.map((r,n)=>n===i?{...r,...row}:r)};
}
export function ingest(v:View,e:any):View {
  const p=e.params??{};
  if(p.threadId && v.threadId && p.threadId!==v.threadId) return v;
  const m=e.method;
  if(m==='turn/started') return {...v,status:'Working',turnId:p.turn.id};
  if(m==='turn/completed') return {...v,status:p.turn.status==='failed'?'Failed':p.turn.status==='interrupted'?'Interrupted':'Ready',turnId:undefined};
  if(m==='error') return putRow({...v,status:'Error'},{id:`error-${Date.now()}`,kind:'error',text:safeText(p.error?.message??p.message??'Request failed')});
  if(m==='item/agentMessage/delta'||m==='item/plan/delta'||m==='item/reasoning/summaryTextDelta'||m==='item/commandExecution/outputDelta') {
    const id=`${p.turnId}/${p.itemId}${m.includes('reasoning')?'/summary':''}`;
    const old=v.rows.find(x=>x.id===id);
    return putRow(v,{id,kind:m.includes('reasoning')?'summary':m.includes('commandExecution')?'tool':m.includes('plan')?'plan':'assistant',text:(old?.text??'')+safeText(p.delta),status:'streaming'});
  }
  if(m==='item/started'||m==='item/completed') {
    const i=p.item; if(!i) return v;
    const id=`${p.turnId}/${i.id}`;
    if(i.type==='userMessage') return v; // local echo already owns the user row
    if(i.type==='agentMessage'||i.type==='plan') return putRow(v,{id,kind:i.type==='plan'?'plan':'assistant',text:safeText(i.text??v.rows.find(r=>r.id===id)?.text??''),status:m==='item/completed'?'done':'streaming'});
    if(i.type==='reasoning') return v;
    const label=i.command??i.tool??i.type;
    return putRow(v,{id,kind:'tool',text:safeText(label)+(i.aggregatedOutput?'\n'+safeText(i.aggregatedOutput):''),status:i.status??(m==='item/completed'?'done':'running')});
  }
  return v;
}
export function approvalResponse(request:any,allow:boolean):any {
  switch(request.method) {
    case 'item/commandExecution/requestApproval': case 'item/fileChange/requestApproval':return {decision:allow?'accept':'decline'};
    case 'item/permissions/requestApproval':return {permissions:allow?request.params.permissions:{},scope:'turn'};
    case 'mcpServer/elicitation/request':
      if(allow) throw Error('Use /answer with the requested form fields; complete URL authorization in your browser.');
      return {action:'decline'};
    default:throw Error('This request needs /answer, or interrupt the turn with Esc.');
  }
}

export function validateAnswer(request:any,result:any):void {
  if(request.method==='item/tool/requestUserInput') {
    if(!result||!result.answers||typeof result.answers!=='object'||Array.isArray(result.answers))throw Error('Expected {"answers":{"question_id":{"answers":["text"]}}}.');
    const questions=request.params.questions??[];
    for(const q of questions){
      const a=result.answers[q.id]?.answers;
      if(!Array.isArray(a)||!a.length||!a.every((s:unknown)=>typeof s==='string'&&s.trim()))throw Error(`Answer required: ${q.id}`);
    }
    if(Object.keys(result.answers).some(id=>!questions.some((q:any)=>q.id===id)))throw Error('Unknown question id.');
    return;
  }
  if(request.method==='mcpServer/elicitation/request'&&request.params.mode==='form') {
    if(!['accept','decline','cancel'].includes(result?.action))throw Error('Expected action: accept, decline, or cancel.');
    return;
  }
  throw Error('This request cannot be answered as a form. Use /allow, /deny, or Esc.');
}

/** Historical pages are oldest-first here; retain newer/live versions for overlapping items. */
export function prependHistory(view:View, older:Row[]):View {
 const current=new Set(view.rows.map(row=>row.id));
 const seen=new Set<string>();
 const unique=older.filter(row=>!current.has(row.id)&&!seen.has(row.id)&&!!seen.add(row.id));
 return {...view,rows:[...unique,...view.rows]};
}
export function hydrateTurns(turns:any[],threadId:string):View {
 let v:View={...initialView,threadId};
 for(const t of turns)for(const i of t.items??[]) {
  if(i.type==='userMessage')v=putRow(v,{id:`${t.id}/${i.id}`,kind:'you',text:safeText(i.content?.map((c:any)=>c.text??`[${c.type}]`).join('\n'))});
  else v=ingest(v,{method:'item/completed',params:{threadId,turnId:t.id,item:i}});
 }
 return v;
}
