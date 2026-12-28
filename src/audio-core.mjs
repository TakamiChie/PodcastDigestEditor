export function parseTime(value) {
  const text = String(value).trim().replace(/秒$/, "");
  if (!/^\d+(?:\.\d+)?$|^\d+:\d{1,2}(?::\d{1,2})?(?:\.\d+)?$/.test(text)) throw new Error("時刻は秒数（例：83.5）または 01:23、1:02:03 で指定してください。");
  const parts = text.split(":").map(Number);
  if (parts.slice(1).some(n => n >= 60)) throw new Error("分・秒は60未満で指定してください。");
  const result = parts.reduce((s, n) => s * 60 + n, 0);
  if (!Number.isFinite(result)) throw new Error("時刻が無効です。");
  return result;
}
export function formatTime(seconds, fraction = false) {
  const ticks = Math.max(0, Math.round(seconds * (fraction ? 1000 : 1)));
  const n = fraction ? Math.floor(ticks / 1000) : ticks;
  const h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60), s = n % 60;
  return (h ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") + (fraction ? "." + String(ticks % 1000).padStart(3, "0") : "");
}
export function parseBulk(line) {
  let m = line.trim().match(/^(.+?)\s*から\s*(.+?)\s*秒間$/);
  if (m) {
    const start = parseTime(m[1]), duration = parseTime(m[2]);
    return {start, end: start + duration};
  }
  m = line.trim().match(/^(.+?)\s*(?:から|[-–—〜～~→,、])\s*(.+?)(?:まで)?$/);
  if (!m) throw new Error("区間の形式が読み取れません：" + line);
  return {start: parseTime(m[1]), end: parseTime(m[2])};
}
export function validateRange(start, end, duration = Infinity) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > duration + 1e-7) throw new Error("開始・終了位置と音声の長さを確認してください。");
}
export function normalizeCuts(cuts, start, end) {
  const sorted = cuts.map(c => ({start: Math.max(start, c.start), end: Math.min(end, c.end)}))
    .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
    .sort((a,b) => a.start - b.start);
  const out = [];
  for (const c of sorted) {
    const last = out.at(-1);
    if (last && c.start <= last.end) last.end = Math.max(last.end, c.end);
    else out.push({...c});
  }
  return out;
}
export function keptParts(clip) {
  let cursor = clip.start;
  const out = [];
  for (const cut of normalizeCuts(clip.cuts, clip.start, clip.end)) {
    if (cut.start > cursor) out.push({start: cursor, end: cut.start});
    cursor = cut.end;
  }
  if (cursor < clip.end) out.push({start: cursor, end: clip.end});
  return out;
}
export function frameParts(clips, sampleRate, bufferLength) {
  return clips.flatMap(c => keptParts(c).map(p => ({
    start: Math.max(0, Math.min(bufferLength, Math.round(p.start * sampleRate))),
    end: Math.max(0, Math.min(bufferLength, Math.round(p.end * sampleRate))),
    clipId: c.id
  })).filter(p => p.end > p.start));
}
export function detectSilence(buffer, start, end, threshold, minSeconds, pad) {
  const rate = buffer.sampleRate;
  const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
  const window = Math.max(1, Math.round(rate * 0.01)), limit = 10 ** (threshold / 20);
  const begin = Math.max(0, Math.round(start * rate)), finish = Math.min(buffer.length, Math.round(end * rate));
  let silent = null;
  const found = [];
  const close = (i) => {
    if (silent !== null && (i - silent) / rate >= minSeconds) {
      const a = silent / rate + pad, b = i / rate - pad;
      if (b > a) found.push({start: a, end: b});
    }
    silent = null;
  };
  for (let i = begin; i < finish; i += window) {
    let peak = 0;
    const next = Math.min(i + window, finish);
    for (const channel of channels) {
      for (let j = i; j < next; j++) peak = Math.max(peak, Math.abs(channel[j]));
    }
    if (peak <= limit) { if (silent === null) silent = i; }
    else close(i);
  }
  close(finish);
  return found;
}
export function renderWav(buffer, parts) {
  const rate = buffer.sampleRate, channels = buffer.numberOfChannels;
  const frames = parts.reduce((n, p) => n + p.end - p.start, 0);
  const size = frames * channels * 2;
  if (!frames || size > 0xffffffff - 36) throw new Error("書き出せる音声の長さを超えています。");
  const bytes = new Uint8Array(44 + size), view = new DataView(bytes.buffer);
  const str = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  str(0,"RIFF"); view.setUint32(4,36+size,true); str(8,"WAVE"); str(12,"fmt ");
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,channels,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate*channels*2,true);
  view.setUint16(32,channels*2,true); view.setUint16(34,16,true); str(36,"data"); view.setUint32(40,size,true);
  const data = Array.from({length: channels}, (_, i) => buffer.getChannelData(i));
  let offset = 44;
  for (const p of parts) {
    for (let i = p.start; i < p.end; i++) {
      for (const ch of data) {
        const x = Math.max(-1, Math.min(1, ch[i]));
        view.setInt16(offset, x < 0 ? Math.round(x * 32768) : Math.round(x * 32767), true);
        offset += 2;
      }
    }
  }
  return bytes;
}
