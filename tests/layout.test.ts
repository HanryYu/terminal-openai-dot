import test from 'node:test';
import assert from 'node:assert/strict';
import {wrapText} from '../src/layout.js';
test('Chinese and emoji occupy terminal cells without breaking graphemes',()=>{
 assert.deepEqual(wrapText('你好世界',4),['你好','世界']);
 assert.deepEqual(wrapText('👨‍👩‍👧‍👦a',2),['👨‍👩‍👧‍👦','a']);
 assert.deepEqual(wrapText('a\n\nb',10),['a','','b']);
});

test('viewport keeps the same content when history is prepended or live lines are appended',async()=>{
 const {anchorOffset,scrollOffset}=await import('../src/layout.js');
 const visible=(lines:string[],offset:number,height:number)=>lines.slice(Math.max(0,lines.length-offset-height),lines.length-offset);
 const original=['a','b','c','d','e','f'];
 const offset=2,height=3, expected=visible(original,offset,height);
 const prepended=['x','y',...original];
 const appended=[...original,'g','h'];
 assert.deepEqual(visible(prepended,anchorOffset(original,prepended,offset,height,height),height),expected);
 assert.deepEqual(visible(appended,anchorOffset(original,appended,offset,height,height),height),expected);
 const atTop=scrollOffset(0,99,original.length,height);
 const afterLoad=anchorOffset(original,prepended,atTop,height,height,true);
 assert.deepEqual(visible(prepended,afterLoad,height),visible(original,atTop,height));
 assert.deepEqual(visible(prepended,scrollOffset(afterLoad,2,prepended.length,height),height),['x','y','a']);
 assert.equal(anchorOffset(original,appended,0,height,height),0);
 assert.equal(scrollOffset(3,-50,20,6),0);
});
test('SGR wheel reports are recognized without treating clicks as scrolling',async()=>{
 const {mouseWheel}=await import('../src/layout.js');
 assert.equal(mouseWheel('[<64;20;5M'),3);
 assert.equal(mouseWheel('[<65;20;5M'),-3);
 assert.equal(mouseWheel('[<0;20;5M'),0);
 assert.equal(mouseWheel('hello'),0);
});

test('closing punctuation moves with the preceding grapheme without losing text',()=>{
 for(const [text,width,expected] of [
  ['一二三。',6,['一二','三。']],
  ['AB👨‍👩‍👧‍👦。',4,['AB','👨‍👩‍👧‍👦。']],
  ['abc.',3,['ab','c.']],
  ['a 。',3,['a',' 。']],
 ] as [string,number,string[]][]){
  const lines=wrapText(text,width);assert.deepEqual(lines,expected);assert.equal(lines.join(''),text);
 }
});
