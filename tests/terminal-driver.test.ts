import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {TerminalDriver} from '../src/tui/terminal.js';
import {InputDecoder} from '../src/tui/input.js';
class FakeIn extends EventEmitter {isTTY=true;raw:boolean[]=[];setRawMode(value:boolean){this.raw.push(value);return this} setEncoding(){return this} resume(){return this} pause(){return this}}
class FakeOut extends EventEmitter {isTTY=true;columns=80;rows=24;output='';write(text:string){this.output+=text;return true}}
test('focus reports decode independently from keyboard, paste and mouse',()=>{
 const decoder=new InputDecoder();assert.deepEqual(decoder.feed('\x1b['),[]);
 assert.deepEqual(decoder.feed('I\x1b[O'),[{type:'focus',focused:true},{type:'focus',focused:false}]);
 assert.deepEqual(decoder.feed('\x1b[200~\x1b[I\x1b[201~'),[{type:'paste',text:'\x1b[I'}]);
});
test('driver disables mouse modes and drops stale reports while preserving focus, keyboard and paste',()=>{
 const stdin=new FakeIn(),stdout=new FakeOut(),focus:boolean[]=[],inputs:any[]=[];
 const driver=new TerminalDriver(stdin as unknown as NodeJS.ReadStream,stdout as unknown as NodeJS.WriteStream);
 driver.start({render:()=>({lines:['hello'],cursor:null}),onInput:e=>inputs.push(e),onFocus:v=>focus.push(v.focused)});
 for(const mode of [1000,1002,1003,1006])assert.ok(stdout.output.includes(`\x1b[?${mode}l`));
 assert.ok(stdout.output.includes('\x1b[?1004h'));assert.ok(stdout.output.includes('\x1b[?2004h'));
 stdin.emit('data','\x1b[I\x1b[<64;5;6Mhello\x1b[O\x1b[200~paste\x1b[201~');
 assert.deepEqual(focus,[true,false]);assert.deepEqual(inputs.map(e=>e.type),['key','paste']);assert.equal(inputs[0].text,'hello');assert.equal(inputs[1].text,'paste');
 driver.stop();for(const mode of [1000,1002,1003,1006])assert.equal(stdout.output.split(`\x1b[?${mode}l`).length-1,2);
 assert.doesNotMatch(stdout.output,/\x1b\[\?100(?:0|2|3|6)h/);
 assert.ok(stdout.output.includes('\x1b[?1004l'));assert.ok(stdout.output.includes('\x1b[?2004l'));assert.ok(stdout.output.includes('\x1b[?1049l'));assert.deepEqual(stdin.raw,[true,false]);
 const stopped=stdout.output;driver.stop();assert.equal(stdout.output,stopped);
});
test('non TTY does not send mouse or focus mode escapes',()=>{
 const stdin=new FakeIn(),stdout=new FakeOut();stdin.isTTY=false;stdout.isTTY=false;
 const driver=new TerminalDriver(stdin as unknown as NodeJS.ReadStream,stdout as unknown as NodeJS.WriteStream);
 driver.start({render:()=>({lines:[],cursor:null}),onInput:()=>{}});driver.stop();
 assert.doesNotMatch(stdout.output,/\x1b\[\?100[02346][hl]/);
});
test('mouse is enabled only for an explicitly opted-in pane',()=>{
 const stdin=new FakeIn(),stdout=new FakeOut(),inputs:string[]=[];
 const driver=new TerminalDriver(stdin as unknown as NodeJS.ReadStream,stdout as unknown as NodeJS.WriteStream,{mouse:true});
 driver.start({render:()=>({lines:[],cursor:null}),onInput:e=>inputs.push(e.type)});
 assert.match(stdout.output,/\x1b\[\?1000h\x1b\[\?1006h/);stdin.emit('data','\x1b[<64;5;6M');assert.deepEqual(inputs,['mouse']);
 driver.stop();assert.ok(stdout.output.endsWith('\x1b[?1049l'));assert.ok(stdout.output.includes('\x1b[?1000l'));
});
test('function keys decode from SS3 and CSI forms',()=>{
 const decoder=new InputDecoder();
 assert.deepEqual(decoder.feed('\x1bOP\x1bOQ\x1b[13~\x1b[14~').map(e=>e.type==='key'?e.name:''),['f1','f2','f3','f4']);
});

test('CSI and Kitty function keys retain modifiers without emitting private-use text',()=>{
 const decoder=new InputDecoder();
 const events=decoder.feed('\x1b[P\x1b[Q\x1b[1;2R\x1b[1;5S\x1b[57364u\x1b[57365u\x1b[57366;2u\x1b[57367;5u');
 assert.deepEqual(events.map(e=>e.type==='key'?e.name:''),['f1','f2','f3','f4','f1','f2','f3','f4']);
 assert.ok(events.every(e=>e.type==='key'&&e.text===''));
 assert.equal(events[2]?.type==='key'&&events[2].shift,true);assert.equal(events[3]?.type==='key'&&events[3].ctrl,true);
 assert.equal(events[6]?.type==='key'&&events[6].shift,true);assert.equal(events[7]?.type==='key'&&events[7].ctrl,true);
 assert.equal(decoder.feed('好')[0]?.type==='key',true);
});
