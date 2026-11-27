// Export an actual Rex PTY frame with its colors; use only the offline demo for shareable images.
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
const [block,stage='before',cols='80',rows='24']=process.argv.slice(2);
if(!block||!/^\d+$/.test(cols)||!/^\d+$/.test(rows)||!/^[-a-z0-9]+$/.test(stage))throw Error('Expected block, stage, columns, rows');
execFileSync('rex',['block','call','-b',block,'resize',JSON.stringify({columns:Number(cols),rows:Number(rows)})]);
await new Promise(resolve=>setTimeout(resolve,1600));
const raw=execFileSync('rex',['capture','-b',block,'--format=html'],{encoding:'utf8'});
const frame=execFileSync('python3',['scripts/pty-screen-html.py',rows],{input:raw,encoding:'utf8'});
const dir=resolve('research/visual');mkdirSync(dir,{recursive:true});
const path=resolve(dir,`${stage}-${cols}x${rows}.html`);
writeFileSync(path,`<!doctype html><meta charset="utf-8"><title>Dot TUI ${stage} ${cols}×${rows}</title>
<style>:root{color-scheme:dark;--vt-palette-0:#171b22;--vt-palette-1:#ef8b8b;--vt-palette-2:#91bb98;--vt-palette-3:#d8b675;--vt-palette-4:#89a8d2;--vt-palette-5:#b49cce;--vt-palette-6:#8cc6c3;--vt-palette-7:#d9dee7;--vt-palette-8:#75808f;--vt-palette-9:#f29d9d;--vt-palette-10:#a5cba9;--vt-palette-11:#e9cb90;--vt-palette-12:#a0bce0;--vt-palette-13:#c5b1dc;--vt-palette-14:#a0d5d0;--vt-palette-15:#f4f5f7}*{box-sizing:border-box}body{margin:0;padding:24px;background:#10141a;color:#d9dee7;font:14px/20px Menlo,'SFMono-Regular','PingFang SC',monospace}main{width:${cols}ch;min-height:${Number(rows)*20}px}main>div{font:inherit!important}span[style*="invert"]{filter:none!important;color:#10141a;background:#d9dee7}</style><main>${frame}</main>`);
console.log(path);
