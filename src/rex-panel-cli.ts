#!/usr/bin/env node
import {execFile,spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {DotBackend} from './backend.js';
import {discoverDot} from './cloud-auth.js';
import {createDemoPanelData,EMPTY_PANEL_DATA,loadDotPanelData,type DotPanelData} from './cloud-panel.js';
import {
  clearBlockResumeState,
  loadBlockResumeState,
  markParentPanelClosed,
  pruneOldResumeStates,
  resolveResumeProgram,
  RexResumeReporter,
  saveBlockResumeState,
} from './rex-resume.js';
import {selectedDotUrl} from './settings.js';
import {buildPanelRows,hitTestSidePanel,maxPanelScroll,panelListHeight,selectableRowIndices} from './side-panel.js';
import {resolveTheme} from './theme.js';
import {resolveSymbols} from './symbols.js';
import {DEFAULT_UI_CONFIG,loadUiConfig,PANEL_TABS,type PanelTab,type UiConfig} from './ui-config.js';
import {renderSidePanelLines} from './tui/widgets.js';
import {TerminalDriver} from './tui/terminal.js';
import type {InputEvent} from './tui/input.js';
import type {RenderedFrame} from './tui/renderer.js';

export function renderStandalonePanelFrame(size:{columns:number;rows:number},data:DotPanelData,config:UiConfig,scroll:number,selectedId?:string):RenderedFrame {
 if(size.columns<20||size.rows<9)return {lines:['Terminal too small'],cursor:null};
 return {lines:renderSidePanelLines({width:size.columns,height:size.rows-1,mode:'drawer',tab:config.panelTab,data,palette:resolveTheme(config.theme,config.colorBlindMode),symbols:resolveSymbols(config.symbolPreset),scrollOffset:scroll,selectedId,focused:true}),cursor:null};
}
export class PanelController {
 tab:PanelTab;scroll=0;selectedId?:string;
 constructor(
  public data:DotPanelData,
  public config:UiConfig,
  private refresh:()=>void,
  private focusParent:()=>void,
  private close:()=>void,
  private onTabChange?:(tab:PanelTab)=>void,
 ){this.tab=config.panelTab;}
 rows(){return buildPanelRows(this.tab,this.data,resolveTheme(this.config.theme,this.config.colorBlindMode),resolveSymbols(this.config.symbolPreset));}
 frame(size:{columns:number;rows:number}){return renderStandalonePanelFrame(size,this.data,{...this.config,panelTab:this.tab},this.scroll,this.selectedId)}
 private setTab(next:PanelTab){if(this.tab===next)return;this.tab=next;this.scroll=0;this.selectedId=undefined;this.onTabChange?.(next);}
 private switchTab(step:number){this.setTab(PANEL_TABS[(PANEL_TABS.indexOf(this.tab)+step+PANEL_TABS.length)%PANEL_TABS.length]!);}
 private move(step:number,height:number){
  const rows=this.rows(),indices=selectableRowIndices(rows);if(!indices.length)return;
  const current=indices.findIndex(i=>{const row=rows[i];return row?.type==='item'&&row.itemId===this.selectedId});
  const selected=indices[Math.max(0,Math.min(indices.length-1,current<0?(step>0?0:indices.length-1):current+step))]!;
  const row=rows[selected];if(row?.type==='item')this.selectedId=row.itemId;
  const h=panelListHeight(height,true);if(selected<this.scroll)this.scroll=selected;if(selected>=this.scroll+h)this.scroll=selected-h+1;
 }
 input(event:InputEvent,size:{columns:number;rows:number}):void {
  const width=size.columns,height=Math.max(8,size.rows-1);
  if(event.type==='mouse'){
   for(const e of event.events){
    if(e.kind==='wheel'){this.scroll=Math.max(0,Math.min(maxPanelScroll(this.rows().length,panelListHeight(height,!!this.selectedId)),this.scroll+(e.button==='up'?-3:3)));continue;}
    if(e.kind!=='press'||e.button!=='left')continue;
    const hit=hitTestSidePanel(e.col-1,e.row-1,{width,height,mode:'drawer',tab:this.tab,rows:this.rows(),scrollOffset:this.scroll,selectedId:this.selectedId});
    if(hit.type==='tab')this.setTab(hit.tab);
    else if(hit.type==='item')this.selectedId=this.selectedId===hit.itemId?undefined:hit.itemId;
    else if(hit.type==='refresh')this.refresh();else if(hit.type==='close')this.focusParent();
   }return;
  }
  if(event.type!=='key')return;
  if(event.ctrl&&['c','b'].includes(event.name)||event.name==='q'){this.close();return;}
  if(event.name==='escape'||event.ctrl&&event.name==='p'){this.focusParent();return;}
  if(/^f[1-4]$/.test(event.name)){this.setTab(PANEL_TABS[Number(event.name.slice(1))-1]!);return;}
  if(event.name==='tab'){this.switchTab(event.shift?-1:1);return;}
  if(event.name==='left'||event.name==='right'){this.switchTab(event.name==='left'?-1:1);return;}
  if(event.name==='r'){this.refresh();return;}
  if(['up','down','j','k'].includes(event.name)){this.move(['up','k'].includes(event.name)?-1:1,height);return;}
  if(event.name==='return'){if(this.selectedId)this.selectedId=undefined;else this.move(1,height);return;}
  const max=maxPanelScroll(this.rows().length,panelListHeight(height,!!this.selectedId));
  if(event.name==='pageup')this.scroll=Math.max(0,this.scroll-6);
  else if(event.name==='pagedown')this.scroll=Math.min(max,this.scroll+6);
  else if(event.name==='home')this.scroll=0;else if(event.name==='end')this.scroll=max;
 }
}
export async function runPanelCli(){
 const resumeReporter=new RexResumeReporter();
 const args=process.argv.slice(2);const demo=args.includes('--demo');const get=(name:string)=>{const i=args.indexOf(name);return i<0?undefined:args[i+1]};
 const parent=get('--parent-block');const ownBlock=process.env.REX_BLOCK;const language=get('--lang')==='zh'?'zh':'en';
 const resumeProgram=resolveResumeProgram();
 pruneOldResumeStates();
 let backend=demo?null:new DotBackend();let backendStarted=false,closed=false,loading=false;
 let panel:PanelController;let timer:ReturnType<typeof setInterval>|undefined;
 const driver=new TerminalDriver(process.stdin,process.stdout,{mouse:true});
 const persistPanelState=(tab:PanelTab)=>{
  if(!ownBlock||!parent)return;
  saveBlockResumeState({kind:'panel',blockId:ownBlock,parentBlockId:parent,tab,updatedAt:Date.now()});
 };
 const reportResume=()=>{resumeReporter.report([resumeProgram],process.cwd());};
 const shutdown=(reason:'user'|'signal')=>{
  if(closed)return;closed=true;
  if(timer)clearInterval(timer);
  process.off('SIGCONT',reportResume);
  if(reason==='user'){
   resumeReporter.clear();
   clearBlockResumeState(ownBlock);
   markParentPanelClosed(parent,ownBlock);
  }
  driver.stop();
  try{backend?.close();}catch{/* Ignore close errors during shutdown. */}
  if(reason==='user'&&ownBlock){
   execFile('rex',['block','close',ownBlock],{timeout:2000},()=>process.exit(0));
   return;
  }
  process.exit(0);
 };
 const focus=()=>{if(!parent)return;const child=spawn('rex',['focus',parent],{stdio:'ignore'});child.on('error',()=>{});};
 let target:{primaryTboId:string|null;rootThreadId:string|null}|undefined;
 const refresh=()=>{if(loading||closed)return;loading=true;panel.data={...panel.data,loading:true,error:undefined};driver.requestRender();
  void (async()=>{try{
   if(demo)panel.data=createDemoPanelData(language);
   else {if(!target){const url=selectedDotUrl(args);if(!url)throw Error('Dot target unavailable');if(!backendStarted){try{await backend!.start();backendStarted=true}catch(error){backend!.close();backend=new DotBackend();throw error}}if(closed)return;target=await discoverDot(backend!,{targetUrl:url});}
    if(!target.primaryTboId)throw Error('Dot unavailable');panel.data=await loadDotPanelData(backend!,{dotId:target.primaryTboId,rootThreadId:target.rootThreadId});}
  }catch{panel.data={...EMPTY_PANEL_DATA,loading:false,error:'Panel unavailable · r to retry'};}finally{loading=false;if(!closed)driver.requestRender();}})();};
 let config:UiConfig;try{config=loadUiConfig()}catch{config={...DEFAULT_UI_CONFIG}};
 const saved=loadBlockResumeState(ownBlock);
 if(saved?.kind==='panel'&&saved.tab)config={...config,panelTab:saved.tab};
 panel=new PanelController({...EMPTY_PANEL_DATA,loading:true},config,refresh,focus,()=>shutdown('user'),tab=>persistPanelState(tab));
 persistPanelState(panel.tab);
 driver.start({render:size=>panel.frame(size),onInput:event=>{panel.input(event,driver.size());driver.requestRender(true)}});
 reportResume();
 process.on('SIGCONT',reportResume);
 process.once('SIGINT',()=>shutdown('user'));
 process.once('SIGTERM',()=>shutdown('signal'));
 process.once('SIGHUP',()=>shutdown('signal'));
 if(process.stdin.isTTY){
  process.stdin.once('end',()=>shutdown('signal'));
  process.stdin.once('close',()=>shutdown('signal'));
 }
 refresh();timer=setInterval(refresh,120_000);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)void runPanelCli();
