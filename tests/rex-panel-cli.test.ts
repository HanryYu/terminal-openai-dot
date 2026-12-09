import test from 'node:test';
import assert from 'node:assert/strict';
import {PanelController} from '../src/rex-panel-cli.js';
import {createDemoPanelData} from '../src/cloud-panel.js';
import {DEFAULT_UI_CONFIG} from '../src/ui-config.js';
import {stripAnsi} from '../src/tui/ansi.js';
import {InputDecoder} from '../src/tui/input.js';
const size={columns:45,rows:24};
test('standalone panel renders actual demo data and supports keyboard, tabs and focus actions',()=>{
 let refresh=0,focus=0,close=0;
 const panel=new PanelController(createDemoPanelData('en'),{...DEFAULT_UI_CONFIG,symbolPreset:'unicode'},()=>refresh++,()=>focus++,()=>close++);
 const input=(key:string)=>{for(const e of new InputDecoder().feed(key))if(e.type!=='focus')panel.input(e,size)};
 assert.match(stripAnsi(panel.frame(size).lines.join('\n')),/Dot · Demo/);
 input('\x1bOQ');assert.equal(panel.tab,'routines');input('\x1b[B');assert.ok(panel.selectedId?.startsWith('routine:'));
 input('r');assert.equal(refresh,1);input('\x1b[Z');assert.equal(panel.tab,'overview');
 input('\x10');assert.equal(focus,1);input('q');assert.equal(close,1);
});
test('side panel responds to mouse tab, item and wheel events only in its own controller',()=>{
 const tabs:string[]=[];
 const panel=new PanelController(createDemoPanelData('en'),{...DEFAULT_UI_CONFIG,symbolPreset:'unicode'},()=>{},()=>{},()=>{},tab=>tabs.push(tab));
 const input=(s:string)=>{for(const e of new InputDecoder().feed(s))if(e.type!=='focus')panel.input(e,size)};
 input('\x1b[<0;10;2M');assert.equal(panel.tab,'routines');
 input('\x1b[<0;5;5M');assert.ok(panel.selectedId?.startsWith('routine:'));
 assert.deepEqual(tabs,['routines']);
});
