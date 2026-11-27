import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

type Runner=(args:string[])=>Promise<string>;
type Result={opened:boolean;reason?:string};
type Options={parentBlock?:string;env?:NodeJS.ProcessEnv;projectDir?:string;dotUrl?:string;demo?:boolean;lang?:string;runner?:Runner;panelProcess?:boolean};
const fullBlock=/^block:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const parse=(s:string):any=>{try{return JSON.parse(s)}catch{throw Error('Invalid Rex response')}};
function defaultRunner(env:NodeJS.ProcessEnv):Runner{return args=>new Promise((resolve,reject)=>execFile('rex',args,{env,timeout:15000,maxBuffer:4*1024*1024},(error,stdout)=>error?reject(Error('Rex command failed')):resolve(stdout)));}
/** Owns only the pane created by this manager; never adopts a similarly named pane. */
export class RexPanelManager {
 private readonly parent:string|undefined;private readonly runner:Runner;private readonly opts:Options;
 private pane?:string;private session?:string;private opening?:Promise<Result>;private closing?:Promise<void>;private closeRequested=false;private uncertain=false;
 constructor(options:Options={}){
  this.opts=options;const env=options.env??process.env;this.parent=options.parentBlock??env.REX_BLOCK;
  this.runner=options.runner??defaultRunner(env);
 }
 get isOpen():boolean{return !!this.pane}
 async open():Promise<Result>{
  if(this.closing)await this.closing;
  if(this.opening)return this.opening;
  if(this.uncertain)return {opened:false,reason:'Previous panel creation outcome is unknown'};
  if(this.pane){const status=await this.paneStatus();if(status==='present')return {opened:true};if(status==='unknown')return {opened:false,reason:'Could not verify the existing panel'};this.pane=undefined;}
  if(this.opts.panelProcess??process.argv.includes('--parent-block'))return {opened:false,reason:'Panel process cannot create a panel'};
  if(!this.parent||!fullBlock.test(this.parent))return {opened:false,reason:'Rex parent pane is unavailable'};
  this.closeRequested=false;
  const operation=this.create();this.opening=operation;
  try{return await operation}finally{if(this.opening===operation)this.opening=undefined}
 }
 private async create():Promise<Result>{
  try{const parent=parse(await this.runner(['block','inspect',this.parent!,'--json']));if(parent.block?.block_id!==this.parent||!parent.session_id||!parent.block?.window_id)throw Error();this.session=parent.session_id}
  catch{return {opened:false,reason:'Rex parent pane is unavailable'}}
  if(this.closeRequested)return {opened:false};
  let tsx:string;try{tsx=createRequire(import.meta.url).resolve('tsx/cli')}catch{return {opened:false,reason:'Panel runtime is unavailable'}}
  const cwd=resolve(this.opts.projectDir??projectRoot),panel=resolve(cwd,'src/rex-panel-cli.ts');
  const childArgs=[process.execPath,tsx,panel,...this.opts.demo?['--demo']:this.opts.dotUrl?['--dot',this.opts.dotUrl]:[],...this.opts.lang?['--lang',this.opts.lang]:[],'--parent-block',this.parent!];
  let created:any;
  try{created=parse(await this.runner(['split','-b',this.parent!,'--split=right','--ratio','33','--focus=false','--label','Dot-Panel','--json','--shell=none','-c',cwd,'--',...childArgs]));}
  catch{this.uncertain=true;return {opened:false,reason:'Panel creation outcome is unknown; check Rex before retrying'}}
  const ids=created?.block_ids;
  if(!Array.isArray(ids)||ids.length!==1||typeof ids[0]!=='string'||!fullBlock.test(ids[0])||ids[0]===this.parent){this.uncertain=true;return {opened:false,reason:'Panel creation outcome is unknown; check Rex before retrying'}}
  this.pane=ids[0];
  // The split flag accepts integer percentages; set the exact 2:1 border via the native API.
  if(!this.closeRequested){try{await this.runner(['api','call','-s',this.session!,'session.resize_pane',JSON.stringify({session_id:this.session,direction:'horizontal',before_block_id:this.parent,after_block_id:this.pane,ratio:2/3})])}catch{/* Older Rex versions keep the initial 67/33 layout. */}}
  if(this.closeRequested){await this.closeOwned();return {opened:false}}
  return {opened:true};
 }
 private async paneStatus():Promise<'present'|'missing'|'unknown'>{
  if(!this.pane||!this.session)return 'missing';
  try{const list=parse(await this.runner(['block','ls','-s',this.session,'--json']));if(!Array.isArray(list.blocks))return 'unknown';return list.blocks.some((b:any)=>b.block_id===this.pane)?'present':'missing'}catch{return 'unknown'}
 }
 async toggle():Promise<Result>{
  if(this.opening){await this.close();return {opened:false}}
  if(this.pane){const status=await this.paneStatus();if(status==='unknown')return {opened:false,reason:'Could not verify the existing panel'};if(status==='present'){await this.close();return {opened:!!this.pane,reason:this.pane?'Could not close panel':undefined}}this.pane=undefined;}
  return this.open();
 }
 async focus():Promise<boolean>{if(await this.paneStatus()!=='present')return false;try{await this.runner(['block','focus',this.pane!]);return true}catch{return false}}
 async selectTab(tab:'overview'|'routines'|'devices'|'plugins'):Promise<boolean>{const key={overview:'f1',routines:'f2',devices:'f3',plugins:'f4'}[tab];return this.sendKey(key)}
 async refresh():Promise<boolean>{return this.sendKey('r')}
 private async sendKey(key:string):Promise<boolean>{if(await this.paneStatus()!=='present')return false;try{await this.runner(['send-key','-b',this.pane!,key]);return true}catch{return false}}
 private async closeOwned():Promise<void>{const pane=this.pane;if(!pane)return;try{await this.runner(['block','close',pane]);if(this.pane===pane)this.pane=undefined}catch{/* Retain ownership if close could not be confirmed. */}}
 async close():Promise<void>{
  if(this.closing)return this.closing;
  this.closeRequested=true;
  const task=(async()=>{if(this.opening)await this.opening;await this.closeOwned()})();this.closing=task;
  try{await task}finally{if(this.closing===task)this.closing=undefined}
 }
}
