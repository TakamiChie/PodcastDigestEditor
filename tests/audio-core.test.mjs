import test from "node:test";
import assert from "node:assert/strict";
import {parseTime, formatTime, parseBulk, validateRange, normalizeCuts, keptParts, frameParts, detectSilence, renderWav} from "../src/audio-core.mjs";

function fakeBuffer(data, sampleRate = 100) {
  return {
    sampleRate, numberOfChannels: data.length, length: data[0].length,
    duration: data[0].length/sampleRate, getChannelData: i => data[i]
  };
}
test("時刻と一括入力", () => {
  assert.equal(parseTime("1:02:03.5"), 3723.5);
  assert.equal(parseTime("83秒"), 83);
  assert.equal(formatTime(59.9999,true), "01:00.000");
  assert.deepEqual(parseBulk("83秒から45秒間"), {start:83,end:128});
  assert.deepEqual(parseBulk("03:15 - 04:20"), {start:195,end:260});
  assert.deepEqual(parseBulk("420, 480"), {start:420,end:480});
  assert.throws(()=>parseTime("00:63"));
  assert.throws(()=>validateRange(0, 11, 10));
});
test("重複カットを統合し残す区間を順に生成", () => {
  const cuts=[{start:2,end:3},{start:2.5,end:4},{start:8,end:11}];
  assert.deepEqual(normalizeCuts(cuts,1,10),[{start:2,end:4},{start:8,end:10}]);
  assert.deepEqual(keptParts({start:1,end:10,cuts}),[{start:1,end:2},{start:4,end:8}]);
  assert.deepEqual(keptParts({start:1,end:2,cuts:[{start:1,end:2}]}),[]);
});
test("無音は全チャンネルで判定し余白を残す", () => {
  const l=new Float32Array(400), r=new Float32Array(400);
  l.fill(.5,0,100);r.fill(.5,250,400);
  const found=detectSilence(fakeBuffer([l,r]),0,4,-42,.6,.1);
  assert.deepEqual(found,[{start:1.1,end:2.4}]);
});
test("WAVのヘッダー・ステレオ・順序・カット位置", () => {
  const a=Float32Array.of(-1,-.5,0,.5,1),b=Float32Array.of(1,.5,0,-.5,-1);
  const buffer=fakeBuffer([a,b],10);
  const clips=[{id:"b",start:.3,end:.5,cuts:[]},{id:"a",start:0,end:.3,cuts:[{start:.1,end:.2}]}];
  const parts=frameParts(clips,10,5);
  assert.deepEqual(parts,[{start:3,end:5,clipId:"b"},{start:0,end:1,clipId:"a"},{start:2,end:3,clipId:"a"}]);
  const bytes=renderWav(buffer,parts),v=new DataView(bytes.buffer);
  assert.equal(Buffer.from(bytes.slice(0,4)).toString(),"RIFF");
  assert.equal(v.getUint16(22,true),2); assert.equal(v.getUint32(24,true),10);
  assert.equal(v.getUint32(40,true),16);assert.equal(bytes.length,60);
  assert.deepEqual(Array.from({length:8},(_,i)=>v.getInt16(44+i*2,true)),[16384,-16384,32767,-32768,-32768,32767,0,0]);
});
