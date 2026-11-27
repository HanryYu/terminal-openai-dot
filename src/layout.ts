import stringWidth from 'string-width';
import {parseMouseEvents} from './mouse.js';
export function wrapText(text:string,width:number):string[]{
 const lines:string[]=[];
 for(const line of text.split('\n')){
  let current='';
  for(const {segment} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(line)){
   if(current && stringWidth(current+segment)>width){
    const parts=[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(current)];
    const last=parts.at(-1)?.segment??'';
    if(/^[，。！？、；：）》】」』,.!?;:)]$/u.test(segment)&&parts.length>1&&stringWidth(last+segment)<=width){
     lines.push(current.slice(0,-last.length));current=last;
    }else{lines.push(current);current='';}
   }
   current+=segment;
  }
  lines.push(current);
 }
 return lines;
}

/** Preserve the first visible line as history changes or reflows. */
export function anchorOffset(oldLines:readonly string[],newLines:readonly string[],offset:number,oldHeight:number,newHeight:number,force=false):number {
 const max=Math.max(0,newLines.length-newHeight);
 if(offset===0&&!force)return 0;
 const start=Math.max(0,oldLines.length-offset-oldHeight);
 for(let i=start;i<Math.min(oldLines.length,start+oldHeight);i++){
  const index=newLines.indexOf(oldLines[i]!);
  if(index>=0)return Math.max(0,Math.min(max,newLines.length-newHeight-index+(i-start)));
 }
 return Math.max(0,Math.min(max,offset));
}
export function scrollOffset(offset:number, delta:number, lineCount:number, height:number):number {
 return Math.max(0,Math.min(Math.max(0,lineCount-height),offset+delta));
}
/** Ink removes ESC from input before dispatching an SGR mouse report. */
export function mouseWheel(input:string):number {
 const events=parseMouseEvents(input);
 let total=0;
 for(const ev of events){
  if(ev.kind==='wheel')total+=ev.button==='up'?3:-3;
 }
 return total;
}
