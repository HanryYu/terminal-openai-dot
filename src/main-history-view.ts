import {safeText,type Row,type View} from './state.js';

type Timestamp=string|number;
export type RoomSenderContext={selfAccountUserId:string;assistantAccountUserIds:readonly string[]};
function time(value:unknown):number|undefined {
 if(typeof value==='number'&&Number.isFinite(value))return value<1e12?value*1000:value;
 if(typeof value==='string'){const n=Date.parse(value);if(Number.isFinite(n))return n;}
 return undefined;
}
function timestamp(value:unknown):Timestamp|undefined {
 return time(value)===undefined?undefined:value as Timestamp;
}
function hidden(value:any):boolean {
 return !!(value?.hidden||value?.is_hidden||value?.is_visually_hidden_from_conversation||value?.metadata?.hidden||value?.metadata?.is_hidden||value?.metadata?.is_visually_hidden_from_conversation);
}
function deleted(value:any):boolean {
 return !!(value?.deleted||value?.is_deleted||value?.deleted_at||value?.status==='deleted');
}
function assistantText(raw:any):string{
 if(hidden(raw)||deleted(raw)||raw?.author?.role!=='assistant')return '';
 const channel=raw.channel??raw.metadata?.channel;
 if(channel&&!['final','commentary'].includes(channel))return '';
 if(raw.recipient&&raw.recipient!=='all')return '';
 const content=raw.content;
 if(!['text','multimodal_text'].includes(content?.content_type))return '';
 if(typeof content?.text==='string')return content.text;
 return Array.isArray(content?.parts)?content.parts.filter((part:unknown)=>typeof part==='string').join('\n'):'';
}
/** Only user messages and visible assistant text are eligible for the timeline. */
function roomRow(item:any,context?:RoomSenderContext):Row|undefined {
 if(!item||typeof item.id!=='string'||hidden(item)||deleted(item))return;
 const channel=item.channel??item.metadata?.channel;
 if(channel&& !['final','commentary'].includes(channel))return;
 if(item.recipient&&item.recipient!=='all')return;
 const assistant=Array.isArray(item.raw_messages);
 if(!assistant&&item.role!=='user')return;
 const text=assistant?item.raw_messages.map(assistantText).filter(Boolean).join('\n\n'):
  typeof item.content?.text==='string'?item.content.text:'';
 const attachments=assistant?undefined:item.content?.attachments??item.attachments;
 const attachmentText=Array.isArray(attachments)?attachments.map((a:any)=>`[${safeText(a.name??a.filename??a.type??'Attachment')}]`).join('\n'):'';
 const visible=[safeText(text),attachmentText].filter(Boolean).join('\n');
 if(!visible)return;
 const sender=item.account_user_id;
 const kind=assistant?'assistant':typeof sender==='string'&&!!sender&&sender===context?.selfAccountUserId?'you':typeof sender==='string'&&!!sender&&context?.assistantAccountUserIds.includes(sender)?'assistant':'participant';
 return {id:`room/${item.id}`,kind,text:visible,status:item.status??'done',createdAt:timestamp(item.created_at),updatedAt:timestamp(item.updated_at)};
}
function older(incoming:Timestamp|undefined,current:Timestamp|undefined):boolean {
 const a=time(incoming),b=time(current);
 return b!==undefined&&(a===undefined||a<b);
}
function sortRows(rows:Row[]):Row[] {
 // Stable sorting preserves server order for equal or absent timestamps.
 return rows.sort((a,b)=>{
  const x=time(a.createdAt),y=time(b.createdAt);
  if(x===undefined&&y===undefined)return 0;
  if(x===undefined)return 1;
  if(y===undefined)return -1;
  return x-y;
 });
}
export function roomRows(items:any[],context?:RoomSenderContext):Row[]{
 return mergeRoomRows({rows:[],status:'Ready'},items,context).rows;
}
/** Merge pages and polls. Absence from a partial page is not a deletion. */
export function mergeRoomRows(view:View,items:any[],context?:RoomSenderContext):View{
 const rows=new Map(view.rows.map(row=>[row.id,row]));
 const tombstones={...view.roomTombstones};
 for(const item of items){
  if(!item||typeof item.id!=='string')continue;
  const id=`room/${item.id}`, old=rows.get(id), updated=timestamp(item.updated_at), tombstone=tombstones[id];
  if(older(updated,old?.updatedAt)||older(updated,tombstone??undefined))continue;
  if(deleted(item)||hidden(item)){
   rows.delete(id);tombstones[id]=updated??null;continue;
  }
  // A timestamped tombstone can only be reversed by a strictly newer revision.
  if(id in tombstones&&(tombstone===null||time(updated)===undefined||time(updated)!<=time(tombstone)!))continue;
  const row=roomRow(item,context);
  if(!row)continue;
  delete tombstones[id];
  rows.set(id,{...row,createdAt:row.createdAt??old?.createdAt,updatedAt:row.updatedAt??old?.updatedAt});
 }
 return {...view,rows:sortRows([...rows.values()]),roomTombstones:tombstones};
}
