'use strict';
// Encode pictures and the camera mix on a shared timeline, independent of
// playback. Loaded only when the viewer opens the video export sheet.
const Video = (() => {
  const u16 = n => [(n >> 8) & 255, n & 255], u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const str = s => [...s].map(c => c.charCodeAt(0));
  const u32s = list => { const out = new Uint8Array(list.length * 4), v = new DataView(out.buffer); list.forEach((n, i) => v.setUint32(i * 4, n)); return out; };
  function box(type, ...parts) {
    const n = parts.reduce((a, p) => a + p.length, 8), out = new Uint8Array(n);
    new DataView(out.buffer).setUint32(0, n); out.set(str(type), 4);
    let at = 8; parts.forEach(p => { out.set(p, at); at += p.length; });
    return out;
  }
  // One chunk per encoded access unit or PCM block. Seal the interleaved
  // payload in small blobs so the JS heap needn't hold a second copy.
  function movie(o, mode) {
    const { width, height, fps, frames } = o, pcm = mode.audio === 'pcm';
    const track = () => ({ sizes: [], offsets: [], keys: [], delays: [] });
    const video = track(), audio = track(), parts = [];
    let bytes = 0, pending = [], sealed = 0;
    function append(t, data) {
      t.sizes.push(data.length); t.offsets.push(bytes);
      bytes += data.length; pending.push(data);
      if (bytes - sealed >= 1048576) {
        parts.push(new Blob(pending)); pending = []; sealed = bytes;
      }
    }
    function output(t) {
      return (chunk, meta) => {
        const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
        const d = meta?.decoderConfig?.description;
        if (t === video && d && !t.config) t.config = ArrayBuffer.isView(d)
          ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(d.slice(0));
        // Some native AAC encoders report their priming delay as a
        // negative initial timestamp. Keep that data for decoder preroll.
        if (t === audio && !t.sizes.length)
          t.skip = Math.max(0, Math.round(-chunk.timestamp * mode.rate / 1e6));
        if (t === video) {
          if (chunk.type === 'key') t.keys.push(t.sizes.length + 1);
          t.delays.push(Math.round(chunk.timestamp * fps / 1e6) - t.sizes.length);
        }
        append(t, data);
      };
    }
    function writePCM(data, n) {
      const bytes = new Uint8Array(n * 4), view = new DataView(bytes.buffer);
      for (let i = 0; i < n; i++) {
        view.setInt16(i * 4, data[i] * 32767, true);
        view.setInt16(i * 4 + 2, data[i + n] * 32767, true);
      }
      append(audio, bytes);
    }

    function finish() {
      if (!video.config || video.sizes.length !== frames) throw Error('Incomplete video from encoder.');
      const tick = 1000, scale = fps * tick, duration = frames * tick, zero = k => new Array(k).fill(0);
      const matrix = [...u32(0x10000), ...zero(12), ...u32(0x10000), ...zero(12), ...u32(0x40000000)];
      const full = (name, ...parts) => box(name, u32(0), ...parts);
      const mvhd = full('mvhd', [...zero(8), ...u32(scale), ...u32(duration), ...u32(0x10000), ...u16(0x100), ...zero(10),
        ...matrix, ...zero(24), ...u32(mode.audio ? 3 : 2)]);
      const dinf = box('dinf', full('dref', u32(1), box('url ', u32(1))));
      const avc1 = box('avc1', [...zero(6), ...u16(1), ...zero(16), ...u16(width), ...u16(height), ...u32(0x480000),
        ...u32(0x480000), ...zero(4), ...u16(1), ...zero(32), ...u16(0x18), ...u16(0xffff)], box('avcC', video.config));
      const audioCount = mode.audio ? Math.round(frames * mode.rate / fps) : 0;
      const audioDuration = audioCount + (audio.skip || 0);
      if (mode.audio === 'aac') {
        // Ignore whole padding packets beyond the requested clip.
        const needed = Math.ceil(audioDuration / 1024);
        if (audio.sizes.length < needed) throw Error('Audio encoder returned an incomplete track.');
        audio.sizes.length = audio.offsets.length = needed;
      }
      function soundEntry() {
        const header = [...zero(6), ...u16(1), ...zero(8), ...u16(2), ...u16(16), ...zero(4), ...u32(mode.rate * 65536)];
        if (pcm) return box('sowt', header);
        // Our fixed AAC-LC encoder uses 48 kHz stereo. Write the two-byte AudioSpecificConfig
        // directly. Some encoders return a whole ES descriptor, which cannot be nested in tag 5.
        const desc = (tag, payload) => [tag, payload.length, ...payload];
        const config = desc(5, [0x11, 0x90]);
        const dec = desc(4, [0x40, 0x15, ...zero(3), ...u32(AAC.bitrate), ...u32(AAC.bitrate), ...config]);
        return box('mp4a', header, full('esds', desc(3, [...u16(2), 0, ...dec, ...desc(6, [2])])));
      }
      function trak(t, base) {
        const sound = t === audio, raw = sound && pcm;
        const count = raw ? audioCount : t.sizes.length, units = sound ? mode.rate : scale;
        const dur = sound ? audioDuration : duration, delta = sound ? (raw ? 1 : 1024) : tick;
        const tkhd = box('tkhd', [...u32(3), ...zero(8), ...u32(sound ? 2 : 1), ...zero(4), ...u32(duration),
          ...zero(12), ...u16(sound ? 0x100 : 0), ...zero(2), ...matrix, ...u32(sound ? 0 : width * 65536), ...u32(sound ? 0 : height * 65536)]);
        const mdhd = full('mdhd', [...zero(8), ...u32(units), ...u32(dur), ...u16(0x55c4), ...zero(2)]);
        const hdlr = full('hdlr', [...zero(4), ...str(sound ? 'soun' : 'vide'), ...zero(12), 0]);
        const header = sound ? full('smhd', u32(0)) : box('vmhd', u32(1), zero(8));
        const stsd = full('stsd', u32(1), sound ? soundEntry() : avc1);
        const last = dur - (count - 1) * delta;
        const stts = full('stts', u32s(last === delta || count === 1 ? [1, count, last] : [2, count - 1, delta, 1, last]));
        const extra = [], edits = [];
        if (sound && t.skip) edits.push(box('edts', full('elst', u32s([1, duration, t.skip, 65536]))));
        if (!sound) {
          extra.push(full('stss', u32(t.keys.length), u32s(t.keys)));
          // B-frames arrive in decode order. Offset their presentation times
          // back to movie time zero so the soundtrack stays in sync.
          if (t.delays.some(Boolean)) {
            const lead = -Math.min(0, ...t.delays);
            extra.push(full('ctts', u32(count), u32s(t.delays.flatMap(d => [1, (d + lead) * tick]))));
            if (lead) edits.push(box('edts', full('elst', u32s([1, duration, lead * tick, 65536]))));
          }
        }
        const stsc = full('stsc', u32s([1, 1, raw ? mode.rate / fps : 1, 1]));
        const stsz = full('stsz', u32(raw ? 4 : 0), u32(count), raw ? [] : u32s(t.sizes));
        const stco = full('stco', u32(t.offsets.length), u32s(t.offsets.map(v => v + base)));
        const stbl = box('stbl', stsd, stts, ...extra, stsc, stsz, stco);
        return box('trak', tkhd, ...edits, box('mdia', mdhd, hdlr, box('minf', header, dinf, stbl)));
      }
      const ftyp = pcm ? box('ftyp', str('qt  '), u32(0), str('qt  ')) : box('ftyp', str('isom'), u32(0x200), str('isomiso2avc1mp41'));
      const moov = at => box('moov', mvhd, trak(video, at), ...(mode.audio ? [trak(audio, at)] : []));
      const base = ftyp.length + moov(0).length + 8;
      const blob = new Blob([ftyp, moov(base), new Uint8Array([...u32(bytes + 8), ...str('mdat')]), ...parts, ...pending],
        { type: pcm ? 'video/quicktime' : 'video/mp4' });
      return { blob, ext: pcm ? 'mov' : 'mp4', slow: false };
    }
    return { video: output(video), audio: output(audio), writePCM, finish };
  }

  // Advance a mono voice through one frame. No timers, source nodes, or
  // full-match PCM buffers. Interpolate gain and pitch across frame boundaries.
  function add(q, buf, n, gain, speed = 1) {
    const { x, step, loop } = q;
    let p = q.pos, g = q.gain, r = q.speed;
    const dg = (gain - g) / n, dr = (speed - r) / n;
    q.gain = gain; q.speed = speed;
    if (loop && g < .0001 && gain < .0001) {
      q.pos = (p + step * (r + speed) * n / 2) % x.length;
      return;
    }
    for (let j = 0; j < n; j++) {
      if (p >= x.length) { if (!loop) break; p -= x.length; }
      const i = Math.floor(p), a = x[i], b = i + 1 < x.length ? x[i + 1] : loop ? x[0] : 0;
      buf[j] += (a + (b - a) * (p - i)) * g;
      p += step * r; r += dr; g += dg;
    }
    q.pos = p;
  }
  function pan(q, rate, buf, out, n) {
    const angle = (1 + q.side) * Math.PI / 4;
    const l = q.dull ? Math.cos(angle) : 1, r = q.dull ? Math.sin(angle) : 1;
    const alpha = q.dull ? 1 - Math.exp(-2 * Math.PI * q.dull / rate) : 1;
    let y = q.y || 0;
    for (let j = 0; j < n; j++) {
      y += (buf[j] - y) * alpha;
      out[j] += l * y; out[n + j] += r * y;
    }
    q.y = y;
  }

  async function soundtrack(rate, fps) {
    const { bank, engines, play, loops } = await Sound.offline();
    const samples = {};
    for (const [name, b] of Object.entries(bank))
      samples[name] = { x: b.getChannelData(0), step: b.sampleRate / rate };
    function spin(name, slot = 0) {
      const b = samples['loop:' + name];
      return { ...b, pos: (.239 * slot * b.step * rate) % b.x.length, loop: true, gain: 0, speed: 1 };
    }
    const cars = new Map(), shots = [], crowd = spin('crowd');
    const buf = new Float32Array(Math.ceil(rate / fps)), out = new Float32Array(buf.length * 2);
    const smooth = (v, target, time) => target + (v - target) * Math.exp(-1 / (fps * time));
    let next;
    function emit(name, level, side, dull, speed, slot) {
      if (name === 'unlight') for (const q of shots) if (q.name === 'light' && slot === q.slot) q.end = true;
      if (!(level > .022) || !samples[name]) return;
      if (shots.length >= 16) {
        const low = shots.reduce((a, b) => a.gain < b.gain ? a : b);
        if (low.gain > level && dull) return;
        shots.splice(shots.indexOf(low), 1);
      }
      shots.push({ ...samples[name], slot, name, side, dull, gain: level, speed, pos: 0 });
    }
    return (s, n, last) => {
      // Repeated source frames (goal celebrations and the final whistle)
      // advance the sound tails but must never trigger the same cue twice.
      if (next === undefined) {
        next = 0;
        while (next < s.events.length && s.events[next].f < s.t) next++;
      }
      while (next < s.events.length && s.events[next].f <= s.t) play(s.events[next++], s.ear, emit);
      out.fill(0);
      for (let j = shots.length - 1; j >= 0; j--) {
        const q = shots[j];
        add(q, buf.fill(0), n, q.end ? 0 : q.gain, q.speed);
        pan(q, rate, buf, out, n);
        if (q.end || q.pos >= q.x.length) shots.splice(j, 1);
      }
      const mix = s.hold || s.ended ? { audible: [], ambience: 0 } : engines(s, cars);
      for (const { c, side, dull } of mix.audible) if (!cars.has(c.slot))
        cars.set(c.slot, { side, dull, loops: loops.map(name => spin(name, c.slot)) });
      for (const [slot, v] of cars) {
        const a = mix.audible.find(a => a.c.slot === slot);
        if (a) {
          v.speed = a.c.speed;
          v.side = smooth(v.side, a.side, .045);
          v.dull = smooth(v.dull, a.dull, .08);
        }
        buf.fill(0);
        v.loops.forEach((q, j) => {
          const gain = a ? smooth(q.gain, a.levels[j], a.fades[j]) : 0;
          const speed = a && j < 2 ? smooth(q.speed, j ? a.rpm / 3 : a.rpm, .075) : 1;
          add(q, buf, n, gain, speed);
        });
        pan(v, rate, buf, out, n);
        if (!a) cars.delete(slot);
      }
      add(crowd, buf.fill(0), n, smooth(crowd.gain, mix.ambience, mix.ambience ? .3 : .06));
      // Soft limit impacts. Fade the last 15 ms of a cut through a long cue.
      for (let i = 0; i < n * 2; i++) {
        const j = i < n ? i : i - n, x = (out[i] + buf[j]) * .82, d = Math.abs(x) - .65;
        const y = d > 0 ? Math.sign(x) * (.65 + .35 * d / (.35 + d)) : x;
        out[i] = last ? y * Math.min(1, (n - 1 - j) / (.015 * rate)) : y;
      }
      return out.subarray(0, n * 2);
    };
  }

  async function config(width, height, fps, bitrate) {
    if (!('VideoEncoder' in window) || !('VideoFrame' in window)) return null;
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e01f', 'avc1.42001f']) {
      const cfg = { codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) { }
    }
    return null;
  }
  const pause = ms => new Promise(ok => setTimeout(ok, ms));

  const AAC = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 96000, aac: { format: 'aac' } };
  async function plan({ w, h, fps, bitrate, audio }, slow) {
    const cfg = !slow && await config(w, h, fps, bitrate);
    if (!cfg || !audio) return { cfg };
    if (window.AudioEncoder && window.AudioData) {
      try {
        if ((await AudioEncoder.isConfigSupported(AAC)).supported) return { cfg, audio: 'aac', rate: AAC.sampleRate };
      } catch (_) {}
    }
    // A phone with H.264 alone can still export offline. QuickTime supports
    // uncompressed stereo, with an integral block of samples per picture.
    return { cfg, audio: 'pcm', rate: Math.round(24000 / fps) * fps };
  }

  // Both tracks use the same frame clock. Backpressure limits outstanding
  // frames without waiting for display refresh or for the speakers to play.
  async function make(o, mode) {
    if (!mode.cfg) return record(o);
    const mix = mode.audio && await soundtrack(mode.rate, o.fps);
    if (o.stopped()) return null;
    const mux = movie(o, mode);
    const time = k => Math.round(k * 1e6 / o.fps), sample = k => Math.round(k * mode.rate / o.fps);
    let audio, video, failed, update = 0, lastYield = performance.now();
    const error = e => { failed = e; };
    // Waiting for encoder events allows the browser to drain its queues.
    // A short timeout also lets cancellation through on a stalled encoder.
    function drain(encoder) {
      return new Promise(resolve => {
        const done = () => { clearTimeout(timer); encoder.ondequeue = null; resolve(); };
        const timer = setTimeout(done, 40);
        encoder.ondequeue = done;
      });
    }
    try {
      video = new VideoEncoder({ output: mux.video, error });
      video.configure(mode.cfg);
      if (mode.audio === 'aac') {
        audio = new AudioEncoder({ output: mux.audio, error });
        audio.configure(AAC);
      }
      for (let k = 0; k < o.frames; k++) {
        if (failed) throw failed;
        if (o.stopped()) return null;
        let state;
        const canvas = o.draw(k, mix ? s => { state = s; } : null);
        const frame = new VideoFrame(canvas, { timestamp: time(k), duration: time(k + 1) - time(k) });
        try { video.encode(frame, { keyFrame: k % (o.fps * 2) === 0 }); } finally { frame.close(); }
        if (mix) {
          const n = sample(k + 1) - sample(k);
          const data = mix(state, n, k === o.frames - 1);
          if (audio) {
            const block = new AudioData({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: mode.rate,
              numberOfFrames: n, timestamp: Math.round(sample(k) * 1e6 / mode.rate) });
            try { audio.encode(block); } finally { block.close(); }
          } else mux.writePCM(data, n);
        }
        const now = performance.now();
        if (now >= update || k + 1 === o.frames) {
          o.progress(k + 1, o.frames); update = now + 100;
        }
        if (now - lastYield > 32) { await pause(0); lastYield = performance.now(); }
        while (!failed && !o.stopped() && (video.encodeQueueSize > 6 || audio?.encodeQueueSize > 16)) {
          await drain(video.encodeQueueSize > 6 ? video : audio);
          lastYield = performance.now();
        }
      }
      if (failed) throw failed;
      if (o.stopped()) return null;
      await Promise.all([video.flush(), audio?.flush()]);
      if (failed) throw failed;
      return o.stopped() ? null : mux.finish();
    } finally {
      if (video && video.state !== 'closed') video.close();
      if (audio && audio.state !== 'closed') audio.close();
    }
  }
  async function record(o) {
    const formats = o.audio
      ? ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm']
      : ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const type = window.MediaRecorder && formats.find(t => MediaRecorder.isTypeSupported(t));
    if (!type) throw new Error('This browser cannot record in real time.');
    // Draw at most once per output frame below. A second timer inside
    // captureStream(fps) can sample the same image twice and lose a frame.
    const parts = [];
    let rec, stream, failed;
    try {
      const sound = o.audio ? await Sound.beginCapture() : null;
      if (o.stopped()) return null;
      stream = o.draw(0).captureStream();
      const [track] = stream.getVideoTracks();
      if (sound) stream.addTrack(sound);
      rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: o.bitrate, audioBitsPerSecond: 96000 });
      rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
      const done = new Promise(ok => { rec.onstop = ok; rec.onerror = e => { failed = e.error || Error('Recording failed'); }; });
      // A short MP4 can end before the first video fragment is ready.
      // Let the recorder finalize both tracks in a single file.
      rec.start();
      const t0 = performance.now();
      let last = -1, ended = false;
      // Sound.frame resets at the final horn. Let it ring over the remaining
      // pictures without starting the cue again on each repeated frame.
      const onAudio = s => { Sound.frame(s); ended = s.ended; };
      while (!o.stopped() && !failed) {
        const k = Math.floor((performance.now() - t0) / 1000 * o.fps);
        if (k >= o.frames) break;
        if (k !== last) {
          o.draw(k, o.audio && !ended ? onAudio : null); track.requestFrame?.(); o.progress(k + 1, o.frames); last = k;
        }
        await new Promise(ok => requestAnimationFrame(ok));
      }
      if (rec.state !== 'inactive') rec.stop();
      await done;
      if (failed) throw failed;
    } finally {
      if (rec && rec.state !== 'inactive') rec.stop();
      stream?.getTracks().forEach(t => t.stop());
      if (o.audio) Sound.endCapture();
    }
    if (o.stopped()) return null;
    if (!parts.length) throw new Error('The recording was empty.');
    return { blob: new Blob(parts, { type: type.split(';')[0] }), ext: type.includes('mp4') ? 'mp4' : 'webm', slow: true };
  }
  return { make, plan };
})();
