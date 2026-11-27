import type {MainHistoryPage,RoomMessage} from './cloud-history.js';

type FetchPage=(options:{after?:string})=>Promise<MainHistoryPage>;
/** Read all forward pages from the last confirmed cursor, plus the latest page for updates. */
export class MainHistorySync {
 private cursor:string|null;
 private stopped=false;
 private running=false;
 private queued=false;
 constructor(initialCursor:string|null,private fetchPage:FetchPage,private merge:(items:RoomMessage[])=>void,private failure:()=>void){this.cursor=initialCursor;}
 close():void {this.stopped=true;this.queued=false;}
 request():void {
  if(this.stopped)return;
  if(this.running){this.queued=true;return;}
  this.running=true;void this.run();
 }
 private async run():Promise<void>{
  try {
   do {
    this.queued=false;
    if(this.cursor){
     const seen=new Set<string>();
     while(this.cursor&&!this.stopped){
      const before:string=this.cursor;
      if(seen.has(before))throw new Error('Repeated history cursor');
      seen.add(before);
      const page=await this.fetchPage({after:before});
      if(this.stopped)return;
      this.merge(page.items);
      const next=page.nextCursor;
      if(next===before)throw new Error('Repeated history cursor');
      // A short final page may have no next cursor; retain its last item for the next sync.
      this.cursor=next??page.items.at(-1)?.id??before;
      if(!next)break;
     }
    }
    if(this.stopped)return;
    const latest=await this.fetchPage({});
    if(this.stopped)return;
    this.merge(latest.items);
    if(!this.cursor)this.cursor=latest.items.at(-1)?.id??null;
   } while(this.queued&&!this.stopped);
  }catch{if(!this.stopped)this.failure();}
  finally{this.running=false;if(this.queued&&!this.stopped)this.request();}
 }
}
