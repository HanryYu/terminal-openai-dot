import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const settingsPath=fileURLToPath(new URL('../.dot-target.json',import.meta.url));
export function selectedDotUrl(args:string[]):string|undefined {
 const index=args.indexOf('--dot');
 if(index>=0){if(!args[index+1])throw Error('--dot requires a ChatGPT Dot URL');return args[index+1];}
 try {const data=JSON.parse(readFileSync(settingsPath,'utf8'));return typeof data.url==='string'?data.url:undefined;}catch(e:any){if(e.code==='ENOENT')return;throw Error('Could not read .dot-target.json');}
}
