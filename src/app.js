import {parseTime, formatTime, parseBulk, validateRange, normalizeCuts, keptParts, frameParts, detectSilence, renderWav} from "./audio-core.mjs";
const $ = id => document.getElementById(id);
const time = n => formatTime(n, true);
let buffer = null, source = null, expectedSource = null, clips = [], active = null;
let context = null, selection = null, drag = null, zoom = 1, pan = 0, waveCache = null;
let seeking = false;
let nodes = [], playing = false, offset = 0, started = 0, playbackMode = "all", playClip = null, playParts = [], playTotal = 0, runId = 0, busy = false;
const ctx = () => context ||= new AudioContext();
const current = () => clips.find(c => c.id === active);
const id = () => crypto.randomUUID();
const status = (s, error = false) => { $("status").textContent = s; $("status").classList.toggle("error", error); };
const report = e => status(e?.message || String(e), true);
const guard = fn => async (...args) => { try { await fn(...args); } catch (e) { report(e); } };
const clipLength = c => keptParts(c).reduce((n,p) => n + p.end-p.start, 0);
const valid = () => !!buffer && clips.every(c => c.end <= buffer.duration + 1e-7);
const partsFor = list => buffer ? frameParts(list, buffer.sampleRate, buffer.length) : [];
const totalFor = list => buffer ? partsFor(list).reduce((n,p) => n + p.end-p.start,0)/buffer.sampleRate : list.reduce((n,c) => n+clipLength(c),0);
const fmt = n => formatTime(n);
function button(label, fn, cls) {
  const b = document.createElement("button"); b.textContent = label; if (cls) b.className = cls;
  b.addEventListener("click", e => { e.stopPropagation(); fn(); }); return b;
}
function choose(c) {
  if (playbackMode === "selection") stopPlayback();
  active = c?.id || null; selection = null; zoom = 1; pan = 0; waveCache = null; render();
}
function changed() {
  stopPlayback(); waveCache = null; render();
}
function addClip(start, end, title = "") {
  validateRange(start, end, buffer?.duration ?? Infinity);
  const c = {id: id(), title: title || "切り抜き " + (clips.length+1), start, end, cuts: []};
  clips.push(c); active = c.id; return c;
}
function render() {
  $("sourceName").textContent = source ? source.name + " ・ " + time(source.duration) + " ・ " + buffer.numberOfChannels + "ch / " + buffer.sampleRate + "Hz" : expectedSource ? "元音声を再選択：" + expectedSource.name : "編集する音声を選択してください";
  $("count").textContent = clips.length + " 件";
  $("clips").replaceChildren();
  clips.forEach((c,i) => {
    const el = document.createElement("div"); el.className = "clip" + (c.id === active ? " active" : "");
    el.addEventListener("click", () => choose(c));
    const top = document.createElement("div"); top.className = "title";
    const num = document.createElement("strong"); num.textContent = String(i+1).padStart(2,"0");
    const name = document.createElement("input"); name.value = c.title; name.setAttribute("aria-label","区間タイトル");
    name.addEventListener("click", e => e.stopPropagation()); name.addEventListener("change", () => { c.title = name.value; if (active === c.id) $("editorTitle").textContent = c.title; });
    top.append(num,name);
    const sub = document.createElement("div"); sub.className = "sub"; sub.textContent = time(c.start)+" – "+time(c.end)+" ・ 残り "+time(clipLength(c));
    const actions = document.createElement("div"); actions.className = "buttons";
    const move = delta => { const j = i+delta; if (j<0 || j>=clips.length) return; [clips[i],clips[j]] = [clips[j],clips[i]]; changed(); };
    const up = button("↑", () => move(-1)), down = button("↓", () => move(1));
    up.disabled = i===0; down.disabled = i===clips.length-1;
    actions.append(up,down,button("削除", () => { clips.splice(i,1); if (active===c.id) { active=clips[Math.min(i,clips.length-1)]?.id || null; selection=null; zoom=1; pan=0; } changed(); }, "danger"));
    el.append(top,sub,actions); $("clips").append(el);
  });
  const c = current();
  $("editArea").hidden = !c; $("emptyEditor").hidden = !!c;
  $("editorTitle").textContent = c?.title || "波形編集";
  $("editorSub").textContent = c ? "元音声 " + time(c.start) + " – " + time(c.end) + "　残り " + time(clipLength(c)) : "左側で区間を追加・選択してください。";
  $("preview").disabled = busy || !buffer || !c || c.end>buffer.duration || !partsFor(c ? [c] : []).length;
  if (c) {
    $("editStart").value = String(c.start); $("editEnd").value = String(c.end);
    $("pan").disabled = zoom===1; $("pan").value = String(Math.round(pan*1000));
    $("cuts").replaceChildren();
    c.cuts.forEach((cut,i) => {
      const row = document.createElement("div"); row.className = "cutRow";
      const span = document.createElement("span"); span.textContent = time(cut.start)+" – "+time(cut.end)+" ("+time(cut.end-cut.start)+")";
      row.append(span,button("取り消す", () => { c.cuts.splice(i,1); changed(); }));
      $("cuts").append(row);
    });
    if (!c.cuts.length) $("cuts").textContent = "除外区間はありません。";
    $("clearCuts").disabled = !c.cuts.length;
    $("autoCut").disabled = !buffer || c.end > buffer.duration || busy;
    syncSelection(); requestAnimationFrame(drawWave);
  }
  const total = totalFor(clips);
  $("duration").textContent = "合計 " + time(total) + " / " + clips.length + " 区間";
  $("saveAudio").disabled = busy || !valid() || !partsFor(clips).length;
  $("saveProject").disabled = busy;
  $("openProject").disabled = busy;
  $("openAudio").disabled = busy;
  $("play").disabled = busy || !valid() || !partsFor(clips).length;
  updateTransport();
}
function syncSelection() {
  $("selStart").value = selection ? String(Number(selection.start.toFixed(4))) : "";
  $("selEnd").value = selection ? String(Number(selection.end.toFixed(4))) : "";
  updateSelection();
}
function selectionClip() {
  const c = current();
  if (!c || !selection || selection.start < c.start || selection.end > c.end + 1e-7 || selection.end <= selection.start) return null;
  return {id: c.id, ...selection, cuts: []};
}
function updateSelection() {
  const range = selectionClip();
  $("previewSelection").disabled = busy || !buffer || !range || range.end > buffer.duration + 1e-7 || !partsFor([range]).length;
  $("selectionInfo").textContent = range ? time(range.start)+" – "+time(range.end)+" ("+time(range.end-range.start)+")" : "波形をドラッグするか、開始・終了時刻を入力してください。";
}
function readSelection() {
  const c = current(), start = parseTime($("selStart").value), end = parseTime($("selEnd").value);
  validateRange(start, end, c.end);
  if (start < c.start) throw new Error("選択範囲は切り抜き区間内にしてください。");
  return {start, end};
}
function editSelection() {
  if (playbackMode === "selection") stopPlayback();
  try { selection = readSelection(); } catch { selection = null; }
  updateSelection();
  drawWave();
}
$("selStart").oninput = $("selEnd").oninput = editSelection;
function viewRange(c) {
  const len = (c.end-c.start)/zoom;
  const start = c.start + (c.end-c.start-len)*pan;
  return {start,end:start+len};
}
function drawWave() {
  const c = current(); if (!c || $("editArea").hidden) return;
  const canvas = $("wave"), rect = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  const w = Math.max(1,Math.round(rect.width*dpr)), h = Math.max(1,Math.round(rect.height*dpr));
  if (canvas.width!==w || canvas.height!==h) { canvas.width=w; canvas.height=h; waveCache=null; }
  const g = canvas.getContext("2d"), v = viewRange(c), span=v.end-v.start, plotH=h-26*dpr, middle=plotH/2;
  const x = t => (t-v.start)/span*w;
  const key = [c.id,v.start,v.end,w,h].join(":");
  if (!waveCache || waveCache.key!==key) {
    const layer=document.createElement("canvas"); layer.width=w; layer.height=h;
    const p=layer.getContext("2d"); p.fillStyle="#102e32"; p.fillRect(0,0,w,h);
    p.strokeStyle="#31545a"; p.beginPath(); p.moveTo(0,middle); p.lineTo(w,middle); p.stroke();
    if (buffer) {
      p.strokeStyle="#71d2b8"; p.beginPath();
      const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
      for (let px=0; px<w; px++) {
        const a=Math.max(0,Math.floor((v.start+span*px/w)*buffer.sampleRate)), b=Math.min(buffer.length,Math.max(a+1,Math.ceil((v.start+span*(px+1)/w)*buffer.sampleRate)));
        let min=0,max=0;
        for(const data of channels) for(let j=a;j<b;j++) {const s=data[j]; if(s<min)min=s; if(s>max)max=s;}
        p.moveTo(px,middle-max*(middle-4*dpr)); p.lineTo(px,middle-min*(middle-4*dpr));
      }
      p.stroke();
    } else {
      p.fillStyle="#b5d6d1"; p.font=14*dpr+"px sans-serif"; p.fillText("元の音声を開くと波形が表示されます",12*dpr,middle);
    }
    p.fillStyle="#b5d6d1"; p.font=11*dpr+"px sans-serif";
    const ticks=Math.max(2,Math.floor(rect.width/110));
    for(let i=0;i<=ticks;i++) {
      const px=w*i/ticks; p.strokeStyle="#31545a"; p.beginPath(); p.moveTo(px,0); p.lineTo(px,plotH); p.stroke();
      const label=time(v.start+span*i/ticks); const tw=p.measureText(label).width;
      p.fillText(label,Math.max(2,Math.min(w-tw-2,px-tw/2)),h-7*dpr);
    }
    waveCache={key,layer};
  }
  g.drawImage(waveCache.layer,0,0);
  function shade(a,b,color) { const l=Math.max(0,x(a)), r=Math.min(w,x(b)); if(r>l){g.fillStyle=color;g.fillRect(l,0,r-l,plotH);} }
  c.cuts.forEach(cut=>shade(cut.start,cut.end,"#ec6a6a88"));
  if(selection) shade(selection.start,selection.end,"#f3c66088");
  const pos = sourcePlayhead();
  if(pos && pos.clipId===c.id && pos.time>=v.start && pos.time<=v.end) {
    g.strokeStyle="#fff"; g.lineWidth=2*dpr; g.beginPath(); g.moveTo(x(pos.time),0); g.lineTo(x(pos.time),plotH); g.stroke();
  }
}
function pointTime(e) {
  const c=current(), v=viewRange(c), r=$("wave").getBoundingClientRect();
  return v.start+(v.end-v.start)*Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
}
$("wave").addEventListener("pointerdown",e=>{
  if(playbackMode==="selection")stopPlayback();
  if(!current())return; $("wave").setPointerCapture(e.pointerId); drag=pointTime(e); selection={start:drag,end:drag};syncSelection();drawWave();
});
$("wave").addEventListener("pointermove",e=>{
  if(drag===null)return; const p=pointTime(e);selection={start:Math.min(p,drag),end:Math.max(p,drag)};syncSelection();drawWave();
});
$("wave").addEventListener("pointerup",()=>{drag=null;});
$("wave").addEventListener("pointercancel",()=>{drag=null;});
new ResizeObserver(()=>drawWave()).observe($("wave"));
function zoomBy(factor) {
  const c=current(); if(!c)return;
  const old=viewRange(c), center=(old.start+old.end)/2;
  zoom=Math.max(1,Math.min(128,zoom*factor)); const len=(c.end-c.start)/zoom, room=c.end-c.start-len;
  pan=room>0?Math.max(0,Math.min(1,(center-len/2-c.start)/room)):0; $("pan").value=pan*1000; $("pan").disabled=zoom===1; drawWave();
}
$("zoomIn").onclick=()=>zoomBy(2); $("zoomOut").onclick=()=>zoomBy(.5); $("zoomReset").onclick=()=>{zoom=1;pan=0;$("pan").value=0;$("pan").disabled=true;drawWave();};
$("pan").oninput=()=>{pan=Number($("pan").value)/1000;drawWave();};
$("addCut").onclick=guard(()=>{
  const c=current();
  c.cuts=normalizeCuts([...c.cuts,readSelection()],c.start,c.end);selection=null;changed();status("カット範囲を追加しました。");
});
$("clearCuts").onclick=()=>{current().cuts=[];changed();};
$("applyRange").onclick=guard(()=>{
  const c=current(), a=parseTime($("editStart").value), b=parseTime($("editEnd").value);
  validateRange(a,b,buffer?.duration??Infinity); c.start=a;c.end=b;c.cuts=normalizeCuts(c.cuts,a,b);selection=null;zoom=1;pan=0;changed();
});
$("autoCut").onclick=guard(async()=>{
  const c=current(), threshold=Number($("threshold").value), min=Number($("silenceMin").value), pad=Number($("padding").value);
  if(!Number.isFinite(threshold)||threshold<-90||threshold>-5||!Number.isFinite(min)||min<.1||min>30||!Number.isFinite(pad)||pad<0||pad>5)throw new Error("無音検出の設定値を確認してください。");
  const found=detectSilence(buffer,c.start,c.end,threshold,min,pad);
  c.cuts=normalizeCuts([...c.cuts,...found],c.start,c.end);changed();status(found.length+" 件の無音候補を検出しました。");
});
$("addForm").onsubmit=guard(e=>{
  e.preventDefault(); const a=parseTime($("start").value), n=parseTime($("end").value);
  addClip(a,$("mode").value==="duration"?a+n:n,$("clipTitle").value.trim()); selection=null;zoom=1;pan=0;changed();
  $("clipTitle").value="";$("start").value="";$("end").value="";status("区間を追加しました。");
});
$("bulkAdd").onclick=guard(()=>{
  const lines=$("bulk").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(!lines.length)throw new Error("区間を入力してください。");
  const parsed=lines.map(parseBulk); parsed.forEach(p=>validateRange(p.start,p.end,buffer?.duration??Infinity)); parsed.forEach(p=>addClip(p.start,p.end));selection=null;zoom=1;pan=0;changed();$("bulk").value="";status(parsed.length+" 件の区間を追加しました。");
});
function setAudio(decoded, name, size) {
  buffer = decoded;
  source = {name, duration: decoded.duration, size};
  expectedSource = source;
  waveCache = null;
}
$("openAudio").onclick=()=>$("audioFile").click();
$("audioFile").onchange=guard(async()=>{
  const file=$("audioFile").files[0];$("audioFile").value="";if(!file)return;
  if(busy)return; busy=true;stopPlayback();render();status("音声データを読み込んでいます…");
  try {
    const decoded=await ctx().decodeAudioData(await file.arrayBuffer());
    const expected=expectedSource || source;
    if(expected && clips.length && (expected.name!==file.name || Math.abs(expected.duration-decoded.duration)>.1) && !confirm("編集データと異なる音源の可能性があります。区間を維持して読み込みますか？")) { status("読み込みを取り消しました。");return; }
    setAudio(decoded, file.name, file.size);
    status(valid()?"音声を読み込みました。":"音源の長さを超える区間があります。時刻を修正してください。",!valid());
  } finally {busy=false;render();}
});
function validateProject(p) {
  if(!p || p.version!==1 || !Array.isArray(p.clips))throw new Error("非対応の編集データ形式です。");
  return p.clips.map((c,i)=>{
    validateRange(c.start,c.end);
    if(!Array.isArray(c.cuts))throw new Error("カット範囲の形式が無効です。");
    for(const x of c.cuts){validateRange(x.start,x.end,c.end);if(x.start<c.start)throw new Error("カット範囲が区間外です。");}
    return {id:id(),title:typeof c.title==="string"?c.title:"切り抜き "+(i+1),start:c.start,end:c.end,cuts:normalizeCuts(c.cuts,c.start,c.end)};
  });
}
async function openProject(file) {
  if (busy) return;
  busy = true;
  render();
  try {
    const project = file ? JSON.parse(await file.text()) : await window.__TAURI__.core.invoke("open_project");
    if (project === null && !file) return;
    const list = validateProject(project);
    if (clips.length && !confirm("現在の編集データを置き換えますか？")) return;
    stopPlayback();
    const expected = typeof project.source?.name === "string" && project.source.name ? project.source : null;
    let loaded = false, loadError = "";
    if (!file && expected) {
      status("元音源を探しています：" + expected.name);
      try {
        const bytes = await window.__TAURI__.core.invoke("open_project_audio");
        if (bytes.byteLength) {
          status("音声データを読み込んでいます…");
          const size = bytes.byteLength;
          const decoded = await ctx().decodeAudioData(bytes);
          setAudio(decoded, expected.name, size);
          loaded = true;
        }
      } catch (error) {
        loadError = "元音源を読み込めませんでした：" + (error.message || String(error));
      }
    }
    if (!loaded && buffer && expected && (source.name !== expected.name || Math.abs(source.duration - expected.duration) > .1)) {
      if (!confirm("現在の音源はJSONに記録された音源と異なります。現在の音源を使用しますか？")) {
        buffer = null;
        source = null;
      }
    }
    clips = list;
    expectedSource = loaded ? source : expected;
    active = clips[0]?.id || null;
    selection = null;
    zoom = 1;
    pan = 0;
    waveCache = null;
    if (!buffer) status("編集データを復元しました。" + loadError + "元音源を開いてください。", !!loadError);
    else if (!valid()) status("音源の長さを超える区間があります。", true);
    else status(loaded ? "編集データと元音源を読み込みました。" : "編集データを復元しました。");
  } finally {
    busy = false;
    render();
  }
}
$("openProject").onclick = guard(() => window.__TAURI__?.core?.invoke ? openProject() : $("projectFile").click());
$("projectFile").onchange = guard(() => {
  const file = $("projectFile").files[0];
  $("projectFile").value = "";
  if (file) return openProject(file);
});
async function save(command, bytes, filename, mime) {
  if(window.__TAURI__?.core?.invoke) return await window.__TAURI__.core.invoke(command,bytes,{headers:{"x-filename":filename}});
  const url=URL.createObjectURL(new Blob([bytes],{type:mime})), a=document.createElement("a");a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);return filename;
}
$("saveProject").onclick=guard(async()=>{
  const data={version:1,source:source||expectedSource,clips:clips.map(({title,start,end,cuts})=>({title,start,end,cuts}))};
  const path=await save("save_project",new TextEncoder().encode(JSON.stringify(data,null,2)),"digest.json","application/json");
  status(path?"編集データを保存しました："+path:"保存を取り消しました。");
});
$("saveAudio").onclick=guard(async()=>{
  if(!valid()||busy)return;busy=true;render();status("WAVを書き出しています…");
  try {
    await new Promise(r=>setTimeout(r,30));
    const bytes=renderWav(buffer,partsFor(clips));
    const path=await save("save_audio",bytes,"digest.wav","audio/wav");
    status(path?"音声を保存しました："+path:"保存を取り消しました。");
  }finally{busy=false;render();}
});
function position() { return playing?Math.min(playTotal,offset+Math.max(0,ctx().currentTime-started)):offset; }
function sourcePlayhead() {
  if(!buffer||!playParts.length||!playing)return null;
  let frame=position()*buffer.sampleRate;
  for(const p of playParts){const n=p.end-p.start;if(frame<n)return{clipId:p.clipId,time:(p.start+frame)/buffer.sampleRate};frame-=n;}
  return null;
}
function cancelNodes() {
  runId++;for(const node of nodes){try{node.stop();}catch{}try{node.disconnect();}catch{}}nodes=[];playing=false;
}
function stopPlayback() {cancelNodes();offset=0;playbackMode="all";playClip=null;playParts=[];playTotal=0;updateTransport();drawWave();}
function pausePlayback(){offset=position();cancelNodes();updateTransport();drawWave();}
async function startPlayback(mode="all",c=null,at=0) {
  cancelNodes(); if(!buffer)return;
  playbackMode=mode;playClip=c?.id||null;playParts=partsFor(mode==="all"?clips:[c]);
  const token=runId, audio=ctx();await audio.resume();if(token!==runId)return;
  playTotal=playParts.reduce((n,p)=>n+p.end-p.start,0)/buffer.sampleRate;
  if(!playTotal)return;
  const rate=buffer.sampleRate;
  let skip=Math.max(0,Math.round(at*rate));
  if(skip>=Math.round(playTotal*rate))skip=0;
  offset=skip/rate;started=audio.currentTime+.08;
  let when=started;
  for(const p of playParts){
    const frames=p.end-p.start;if(skip>=frames){skip-=frames;continue;}
    const node=audio.createBufferSource();node.buffer=buffer;node.connect(audio.destination);
    const length=(frames-skip)/rate;node.start(when,(p.start+skip)/rate,length);nodes.push(node);when+=length;skip=0;
  }
  playing=true;updateTransport();requestAnimationFrame(()=>tick(token));
}
function tick(token){
  if(!playing||token!==runId)return;
  if(position()>=playTotal){stopPlayback();return;}
  updateTransport();drawWave();requestAnimationFrame(()=>tick(token));
}
function updateTransport(){
  const total=playbackMode==="all"?totalFor(clips):playTotal, pos=position();
  $("seek").max=String(total||1);if(!seeking)$("seek").value=String(Math.min(total,pos));$("seek").disabled=!buffer||!total;
  const selectionMode = playbackMode === "selection";
  const displayTime = selectionMode ? time : fmt;
  $("playTime").textContent=displayTime(pos)+" / "+displayTime(total)+(selectionMode?"（選択範囲）":playbackMode==="clip"?"（区間）":"");
  $("previewSelection").textContent=selectionMode&&!playing?"▶ 選択範囲を再開":"▶ 選択範囲を再生";
  $("pause").disabled=!playing;$("stop").disabled=!playing&&!offset;
  $("play").textContent=playing&&playbackMode==="all"?"▶ 先頭から再生":offset&&playbackMode==="all"?"▶ 再開":"▶ 連続再生";
}
$("play").onclick=guard(()=>startPlayback("all",null,playing||playbackMode!=="all"?0:offset));
$("preview").onclick=guard(()=>startPlayback("clip",current(),offset&&playbackMode==="clip"&&playClip===active&&!playing?offset:0));
$("previewSelection").onclick=guard(()=>{
  const range = selectionClip();
  if (!range || $("previewSelection").disabled) return;
  return startPlayback("selection", range, playbackMode==="selection" && !playing ? offset : 0);
});
$("pause").onclick=pausePlayback;$("stop").onclick=stopPlayback;
$("seek").onpointerdown=()=>{seeking=true;};
$("seek").onpointercancel=()=>{seeking=false;};
$("seek").onpointerup=()=>{seeking=false;};
$("seek").onchange=guard(async()=>{
  seeking=false;
  const at=Number($("seek").value), mode=playbackMode, c=mode==="selection"?selectionClip():clips.find(x=>x.id===playClip);
  if(playing){await startPlayback(mode,c,at);}else{offset=at;updateTransport();}
});
render();

