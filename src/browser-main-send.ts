import {execFile} from 'node:child_process';
import type {RoomMessage} from './cloud-history.js';

type Runner = (args:string[])=>Promise<string>;
type SendOptions = {selfAccountUserId:string;loadHistory:()=>Promise<RoomMessage[]>};
type Target = {browser:string;tab:string};
type Pending = {text:string;selfAccountUserId:string;baseline:Set<string>};
type Inspection = {available:boolean;reason?:string;hasDraft?:boolean};
export class SendOutcomeUnknownError extends Error { constructor(){super('Send outcome is unknown. Check the conversation before trying again.');this.name='SendOutcomeUnknownError';} }
const normalize=(text:string)=>text.replace(/\r\n?/g,'\n');
const composer='div.ProseMirror[contenteditable="true"][role="textbox"]';
const sendButton='button[aria-label="Send"],button[aria-label="发送"]';
// ProseMirror represents paragraph boundaries as blocks and hard breaks as <br>.
// innerText inserts extra blank lines between paragraphs, so read the visible DOM structure.
export const composerTextReader = String.raw`(root=>{
 const blocks=new Set(['P','DIV','LI','BLOCKQUOTE','PRE','H1','H2','H3','H4','H5','H6']);
 const read=node=>{
  if(node.nodeType===3)return node.nodeValue??'';
  if(node.nodeType!==1)return '';
  if(node.tagName==='BR')return '\n';
  const children=[...node.childNodes];
  if(blocks.has(node.tagName)&&children.length===1&&children[0].nodeType===1&&children[0].tagName==='BR')return '';
  let result='',previousBlock=false,started=false;
  for(const child of children){const block=child.nodeType===1&&blocks.has(child.tagName);if(started&&(block||previousBlock))result+='\n';result+=read(child);started=true;previousBlock=block;}
  return result;
 };return read(root);
})`;
// Browsers may encode ordinary rendered spaces as NBSP in contenteditable DOM.
export const composerTextMatches = String.raw`((actual,expected)=>{const a=[...actual],b=[...expected];return a.length===b.length&&a.every((ch,i)=>ch===b[i]||(ch==='\u00a0'&&b[i]===' '));})`;
// A visible attachment outside the editable text is still part of the pending draft.
export const composerHasAttachments = String.raw`(editor=>{const root=editor.closest('[class*="ComposerLayoutRoot-"]')??editor;return [...root.querySelectorAll('img,video,a,button[aria-label*="Remove" i],button[aria-label*="移除"],button[aria-label*="删除"]')].some(e=>e.getClientRects().length>0)||[...root.querySelectorAll('input[type=file]')].some(e=>e.files?.length>0);})`;
function defaultRunner(args:string[]):Promise<string>{return new Promise((resolve,reject)=>execFile('terminal-browser',args,{timeout:15_000,maxBuffer:1024*1024},(error,stdout)=>error?reject(new Error('Browser operation failed')):resolve(stdout)));}
function identity(input:string):string {const u=new URL(input);if(u.protocol!=='https:'||u.hostname!=='chatgpt.com'||u.port||u.username||u.password||!/^\/dots\/[^/]+\/?$/.test(u.pathname))throw new Error('Invalid Dot target');return `${u.origin}${u.pathname.replace(/\/$/,'')}`;}
function parse(output:string):any {try{let value=JSON.parse(output);if(typeof value==='string')value=JSON.parse(value);return value}catch{throw new Error('Invalid browser response')}}
export class BrowserMainSender {
 private readonly target:string; private readonly runner:Runner; private readonly timeoutMs:number;private readonly pollMs:number;
 private pending:Pending|null=null;private busy=false;
 constructor(targetUrl:string,options:{runner?:Runner;timeoutMs?:number;pollMs?:number}={}){this.target=identity(targetUrl);this.runner=options.runner??defaultRunner;this.timeoutMs=options.timeoutMs??20_000;this.pollMs=options.pollMs??1000;}
 private async run(args:string[]):Promise<string>{try{return await this.runner(args)}catch{throw new Error('Browser operation failed')}}
 private async locate():Promise<Target>{
  const data=parse(await this.run(['ls','--all','--json']));const matches:Target[]=[];
  for(const browser of data.browsers??[])for(const tab of browser.tabs??[]){try{if(identity(tab.url)===this.target)matches.push({browser:String(browser.key),tab:String(tab.id)})}catch{}}
  if(matches.length!==1)throw new Error(matches.length?'Multiple matching Dot tabs':'Dot tab is not open');return matches[0];
 }
 private async action(t:Target,...args:string[]):Promise<string>{return this.run(['action','--browser',t.browser,'--tab',t.tab,'--',...args]);}
 private async done(t:Target):Promise<void>{try{await this.run(['action','--browser',t.browser,'done'])}catch{/* Best-effort indicator cleanup. */}}
 private async state(t:Target,expected?:string):Promise<{valid:boolean;empty:boolean;matches:boolean}>{
  const script=`(()=>{const target=${JSON.stringify(this.target)}, expected=${JSON.stringify(expected??null)};const norm=s=>s.replace(/\\r\\n?/g,'\\n');const c=[...document.querySelectorAll(${JSON.stringify(composer)})].filter(e=>e.getClientRects().length);const b=[...document.querySelectorAll(${JSON.stringify(sendButton)})].filter(e=>e.getClientRects().length);const value=c.length===1?norm((${composerTextReader})(c[0])):null;const attached=c.length===1&&(${composerHasAttachments})(c[0]);return JSON.stringify({valid:location.origin+location.pathname.replace(/\\/$/,'')===target&&c.length===1&&b.length===1,empty:c.length===1&&value===''&&!c[0].querySelector('img,[contenteditable=false]')&&!attached,matches:expected!==null&&!attached&&value!==null&&(${composerTextMatches})(value,norm(expected))});})()`;
  const result=parse(await this.action(t,'eval',script));if(typeof result.valid!=='boolean'||typeof result.empty!=='boolean'||typeof result.matches!=='boolean')throw new Error('Invalid browser response');return result;
 }
 async inspect():Promise<Inspection>{let t:Target;try{t=await this.locate()}catch(error){const message=error instanceof Error?error.message:'';return {available:false,reason:message==='Multiple matching Dot tabs'||message==='Dot tab is not open'?message:'Could not list browser tabs'}}try{const s=await this.state(t);return s.valid?{available:true,hasDraft:!s.empty}:{available:false,reason:'Dot composer is unavailable'}}catch{return {available:false,reason:'Could not inspect Dot page'}}finally{await this.done(t)}}
 private find(items:RoomMessage[],pending:Pending):RoomMessage|undefined{return items.find(item=>!pending.baseline.has(item.id)&&(item as any).account_user_id===pending.selfAccountUserId&&typeof item.content?.text==='string'&&normalize(item.content.text)===pending.text);}
 async send(text:string,options:SendOptions):Promise<RoomMessage>{
  if(this.busy||this.pending)throw new SendOutcomeUnknownError();
  if(!text||!options.selfAccountUserId)throw new Error('A message and verified sender are required');
  this.busy=true;let t:Target|undefined;
  try{
   const normalized=normalize(text);t=await this.locate();const first=await this.state(t);
   if(!first.valid)throw new Error('Dot composer is unavailable');if(!first.empty)throw new Error('Dot composer contains a draft');
   const baseline=new Set((await options.loadHistory()).map(x=>x.id));
   const before=await this.state(t);if(!before.valid||!before.empty)throw new Error('Dot composer changed');
   await this.action(t,'fill',composer,normalized);
   const filled=await this.state(t,normalized);if(!filled.valid||!filled.matches)throw new Error('Dot composer changed before sending');
   const pending:Pending={text:normalized,selfAccountUserId:options.selfAccountUserId,baseline};this.pending=pending;
   try{await this.action(t,'click',sendButton)}catch{/* Click may have reached the page. */}
   const end=Date.now()+this.timeoutMs;
   do {try{const found=this.find(await options.loadHistory(),pending);if(found){this.pending=null;return found}}catch{/* outcome remains unknown */}
    if(Date.now()>=end)break;await new Promise(resolve=>setTimeout(resolve,Math.min(this.pollMs,Math.max(0,end-Date.now()))));
   }while(true);
   throw new SendOutcomeUnknownError();
  }finally{if(t)await this.done(t);this.busy=false;}
 }
 async reconcile(options:SendOptions):Promise<RoomMessage|null>{
  if(this.busy)throw new Error('A browser operation is already running');
  if(!this.pending)return null;
  if(options.selfAccountUserId!==this.pending.selfAccountUserId)throw new Error('Sender identity changed');
  this.busy=true;try{const found=this.find(await options.loadHistory(),this.pending);if(!found)return null;this.pending=null;return found}finally{this.busy=false;}
 }
}
