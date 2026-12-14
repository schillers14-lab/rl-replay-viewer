'use strict';
// The same simulator events drive sound and visual effects. Older replays only
// have positions, boost and flags, so infer their missing events from motion.
const Sound = (() => {
  let ctx, master, comp, speaker, capture, bank, loading, crowd, sleep, watchdog, on = localStorage.getItem('rl-sound') !== '0';
  let lastKey = null, lastT = 0, next = 0, stamp = 0, active = false, preview = 0;
  const voices = new Map(), live = new Set(), clamp = x => Math.min(1, Math.max(0, x));
  const MIX = { hit0: .85, hit1: 1, bounce: .79, wall: .89, post: .92, jump: 1, jump2: .86, flip: .92, land: .62,
    bump: .79, pad: .86, bigpad: .79, light: .56, unlight: .56, sonic: .45, demo: .94, goal: .95, cheer: .78,
    go: .84, end: 1.85, idle: .5, revs: .22, boost: .86, tyres: .47, wind: .59, crowd: .085 };

  function plan(d, pads) {
    const N = d.frames, fps = d.fps, B = d.ball, out = [], cut = new Set(d.cuts), bump = new Set(), G = 650 / fps;
    const add = (f, kind, p, gain, slot = -1) => out.push({ f, kind, p, gain: Math.max(0, Math.min(1, gain)), slot });
    const told = Array.isArray(d.acts), names = d.act_names || [], touched = new Set();
    const where = (c, i) => [c[11 * i], c[11 * i + 1], c[11 * i + 2]];
    if (told) d.acts.forEach(([f, s, a, k]) => {
      const i = Math.max(0, Math.min(N - 1, f)), kind = names[a];
      if (kind === 'hit') for (let j = i - 4; j <= i + 4; j++) touched.add(j);
      add(i, kind, kind === 'hit' ? [B[3 * i], B[3 * i + 1], B[3 * i + 2]] : where(d.cars[s], i), k / 100, s);
    });
    const fresh = i => cut.has(i) || cut.has(i + 1) || cut.has(i - 1);
    // the first kickoff, every goal, and the final horn. Later kickoffs get no call of their own: in these recordings
    // a kickoff follows its goal on the very next frame, so the call would only sit on top of the goal's sound.
    add(0, 'go', null, 1);
    d.goals.forEach(g => { const i = Math.max(0, Math.min(N - 1, g.f)); add(g.f, 'goal', [B[3 * i], B[3 * i + 1], B[3 * i + 2]], 1); });
    add(N - 1, 'end', null, 1);
    // the ball: a sudden change of its speed (gravity taken out) is a touch by a car, or a bounce
    let run = null;
    for (let i = 1; i + 1 < N; i++) {
      const dv = fresh(i) ? [0, 0, 0] : [0, 1, 2].map(o => (B[3 * i + 3 + o] - 2 * B[3 * i + o] + B[3 * i - 3 + o]) * fps);
      if (!fresh(i)) dv[2] += G;
      if (Math.hypot(...dv) < 140) { run = null; continue; }
      if (run) { run.dv = run.dv.map((v, o) => v + dv[o]); run.ev.gain = Math.min(1, Math.hypot(...run.dv) / 2600); continue; }
      const p = [B[3 * i], B[3 * i + 1], B[3 * i + 2]];
      let near = 1e9, who = -1;
      d.cars.forEach((c, s) => { if (c[11 * i + 10] & 1) return; const gap = Math.hypot(c[11 * i] - p[0], c[11 * i + 1] - p[1], c[11 * i + 2] - p[2]); if (gap < near) { near = gap; who = s; } });
      const frame = Math.abs(p[1]) > 4950 && p[2] < 800 && (Math.abs(Math.abs(p[0]) - 893) < 170 || Math.abs(p[2] - 643) < 170) && Math.abs(p[0]) < 1100;
      if (told && (touched.has(i) || near < 200)) { run = null; continue; }      // a car's touch: already told
      const kind = !told && near < 310 ? 'hit' : frame ? 'post' : p[2] < 140 ? 'bounce' : 'wall';
      const ev = { f: i, kind, p, gain: Math.min(1, Math.hypot(...dv) / 2600), slot: kind === 'hit' ? who : -1 };
      out.push(ev); run = { dv, ev };
    }
    // each car
    d.cars.forEach((c, s) => {
      const at = (i, o) => c[11 * i + o], gone = i => at(i, 10) & 1;
      const hop = i => Math.abs(at(i + 1, 0) - at(i, 0)) + Math.abs(at(i + 1, 1) - at(i, 1)) > 900;
      let quiet = { jump: -99, flip: -99, land: -99, bump: -99, sonic: -99 }, fast = false, lastOn = -99, began = 0;
      const boost = i => (at(i, 10) & 2) && !gone(i);
      if (boost(0)) { add(0, 'light', where(c, 0), 1, s); lastOn = 0; }
      for (let i = 1; i + 1 < N; i++) {
        const p = [at(i, 0), at(i, 1), at(i, 2)];
        if (gone(i) && !gone(i - 1)) add(i, 'demo', [at(i - 1, 0), at(i - 1, 1), at(i - 1, 2)], 1, s);
        if (gone(i) || gone(i - 1) || gone(i + 1) || cut.has(i) || cut.has(i + 1) || hop(i) || hop(i - 1)) { fast = false; continue; }
        // the boost lights, and is let go. A boost that flickers (off for under a fifth of a second) counts as one burn;
        // it lights more softly when it was off only briefly, and its letting-go is softer after a short burn.
        if (boost(i)) { if (i - lastOn > 7) { add(i, 'light', p, Math.min(1, (i - lastOn) / fps), s); began = i; } lastOn = i; }
        else if (lastOn === i - 1) {
          let again = false;
          for (let j = i + 1; j <= i + 6 && j < N; j++) if (boost(j)) again = true;
          if (!again) add(i, 'unlight', p, Math.min(1, (i - began) / (fps * .5)), s);
        }
        // a boost pad: the boost went up
        const gain = at(i, 9) - at(i - 1, 9);
        if (gain > .5) {
          let big = gain > 13;
          if (!big && at(i, 9) >= 99.5) pads.forEach(([x, y, b]) => { if (b && Math.hypot(p[0] - x, p[1] - y) < 330) big = true; });
          add(i, big ? 'bigpad' : 'pad', p, big ? .9 : .6, s);
        }
        const v0 = [0, 1, 2].map(o => (at(i, o) - at(i - 1, o)) * fps), v1 = [0, 1, 2].map(o => (at(i + 1, o) - at(i, o)) * fps);
        const dv = v1.map((v, o) => v - v0[o]), speed = Math.hypot(...v1);
        // supersonic: once per run-up
        if (!told && speed >= 2200 && !fast && i - quiet.sonic > fps) { add(i, 'sonic', p, .6, s); quiet.sonic = i; }
        if (speed >= 2200) fast = true; else if (speed < 2050) fast = false;
        const low = p[2] < 32 && at(i, 8) > 88, wall = Math.abs(p[0]) > 3960 || Math.abs(p[1]) > 4990 || p[2] > 1960;
        let other = 1e9, pair = 0;
        d.cars.forEach((o, k) => {
          if (k === s || (o[11 * i + 10] & 1)) return;
          const gap = Math.hypot(o[11 * i] - p[0], o[11 * i + 1] - p[1], o[11 * i + 2] - p[2]);
          if (gap < other) { other = gap; pair = Math.min(s, k) * d.cars.length + Math.max(s, k); }
        });
        const kick = Math.hypot(dv[0], dv[1], dv[2] + (low ? 0 : G));
        if (other < 270 && kick > 380 && i - quiet.bump > 6) {
          // Both cars can report the same collision.
          const key = pair * N + i;
          if (![key, key - 1, key + 1].some(t => bump.has(t))) { add(i, 'bump', p, kick / 1800, s); bump.add(key); }
          quiet.bump = i;
        }
        else if (told) continue;
        else if (low && Math.abs(v0[2]) < 70 && v1[2] > 190 && i - quiet.jump > 4) { add(i, 'jump', p, .7, s); quiet.jump = i; }
        else if (v0[2] < -260 && dv[2] > 240 && (at(i + 1, 2) < 45 || wall) && i - quiet.land > 5) { add(i, 'land', p, Math.min(1, -v0[2] / 1400), s); quiet.land = i; }
        else if (!low && p[2] > 55 && !wall && kick > 235 && i - quiet.flip > 5 && i - quiet.jump > 1) {
          // in the air: a second jump pushes the car along its own roof, a dodge pushes it sideways to that
          const lift = (dv[0] * at(i, 6) + dv[1] * at(i, 7) + (dv[2] + G) * at(i, 8)) / 100, rest = Math.sqrt(Math.max(0, kick * kick - lift * lift));
          add(i, lift > 180 && rest < .5 * lift ? 'jump2' : 'flip', p, .7, s); quiet.flip = i;
        }
      }
    });
    // an older recording that marks its dashes but not what the cars did: at least each dash gets its dodge and its landing
    if (!told && d.dashes) d.dashes.forEach(([f, s]) => {
      const i = Math.max(0, Math.min(N - 1, f)), near = (kind, gap) => out.some(e => e.slot === s && e.kind === kind && Math.abs(e.f - i) < gap);
      if (!near('flip', 8)) add(Math.max(0, i - 2), 'flip', where(d.cars[s], i), .7, s);
      if (!near('land', 4)) add(i, 'land', where(d.cars[s], i), .4, s);
    });
    return out.sort((a, b) => a.f - b.f);
  }

  // pack_sounds.py writes a newline-terminated cue sheet followed by one MP3.
  // Decode once on demand. Only the individual mono buffers survive this call.
  async function loadBank(decoder) {
    const reply = await fetch('./sounds.bin');
    if (!reply.ok) throw Error('Sound download failed');
    const raw = await reply.arrayBuffer(), end = new Uint8Array(raw).indexOf(10);
    if (end < 0 || end > 4096) throw Error('Invalid sound bank');
    const sheet = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 0, end)));
    const b = await decoder.decodeAudioData(raw.slice(end + 1)), x = b.getChannelData(0), ms = b.sampleRate / 1000;
    // The pilot tick at 40 ms accounts for codecs that leave encoder padding.
    let peak = 0;
    for (let i = 1; i < ms * 140; i++) if (Math.abs(x[i]) > Math.abs(x[peak])) peak = i;
    const offset = peak - Math.round(ms * 40), result = {};
    for (const [key, [start, len]] of Object.entries(sheet)) {
      const overlap = key.startsWith('loop:') ? Math.round(60 * ms) : 0;
      const i = Math.round(start * ms) + offset, n = Math.round(len * ms) - overlap;
      if (i < 0 || i + n + overlap > x.length) throw Error('Incomplete sound bank');
      const clip = decoder.createBuffer(1, n, b.sampleRate), out = clip.getChannelData(0);
      out.set(x.subarray(i, i + n));
      // Equal-power crossfade across the loop boundary, after decompression.
      for (let j = 0; j < overlap; j++) {
        const a = j * Math.PI / (2 * overlap);
        out[j] = out[j] * Math.sin(a) + x[i + n + j] * Math.cos(a);
      }
      result[key] = clip;
    }
    bank = result;
  }
  async function load(decoder) {
    try {
      return await loadBank(decoder);
    } catch (error) {
      console.warn('Using synthesized replay audio', error);
    }
    const rate = decoder.sampleRate, result = {};
    let seed = 71;
    for (const key of Object.keys(MIX)) {
      const loop = LOOPS.includes(key) || key === 'crowd';
      const note = {go:660, end:440, bigpad:820, pad:1050, goal:120, jump:200, jump2:280}[key];
      const motor = key === 'idle' || key === 'revs';
      const hz = motor ? (key === 'idle' ? 55 : 97) : note || 76;
      const n = loop ? rate : Math.round(rate*(key==='goal' || key==='cheer' ? 1.4 : note ? .32 : .22));
      const clip = decoder.createBuffer(1,n,rate), x = clip.getChannelData(0);
      let noise=0;
      for (let i=0;i<n;i++) {
        seed = (1664525*seed+1013904223) >>> 0;
        noise += .14*(seed/2147483648-1-noise);
        const t=i/rate, u=i/n, phase=2*Math.PI*hz*t;
        const env=loop ? 1 : Math.min(1,t*300)*Math.exp(-6*u)*(1-u);
        const tone=motor ? Math.sin(phase)+.32*Math.sin(3*phase) : Math.sin(phase*(note?1:1-.45*u));
        x[i]=env*((motor?.18:note?.34:loop?0:.38)*tone+(note?.08:motor?.06:.8)*noise);
      }
      result[(loop?'loop:':'')+key]=clip;
    }
    bank=result;
  }
  function unlock(force = false) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if ((!on && !force) || !AC) return;
    clearTimeout(sleep); // A previous replay may have just been closed.
    if (!ctx) {
      try { ctx = new AC({ latencyHint: 'interactive' }); } catch (_) { return; }
      comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -11; comp.knee.value = 12; comp.ratio.value = 6;
      comp.attack.value = .003; comp.release.value = .15;
      master = gain(.82); speaker = gain(1); master.connect(comp); comp.connect(speaker); speaker.connect(ctx.destination);
      document.addEventListener('visibilitychange', () => { if (document.hidden) quiet(); });
    }
    ensureBank(ctx);
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return loading;
  }
  function ensureBank(decoder) {
    if (!loading) loading = load(decoder).catch(e => {
      loading = null; console.warn('Replay audio:', e);
      if (typeof toast === 'function') toast('Replay audio unavailable. Tap the speaker to retry.', true);
    });
    return loading;
  }
  // Offline exports share decoded samples without starting the speaker or
  // touching the live mixer, even when playback is muted.
  async function offline() {
    if (!bank) {
      const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      await (loading || ensureBank(ctx || new OC(1, 1, 48000)));
    }
    if (!bank) throw Error('Replay audio could not be loaded.');
    return { bank, play, engines, loops: LOOPS };
  }
  function gain(value) {
    const g = ctx.createGain(); g.gain.value = value; return g;
  }
  function spatial(dull, side) {
    const low = ctx.createBiquadFilter(), pan = ctx.createStereoPanner ? ctx.createStereoPanner() : gain(1);
    low.type = 'lowpass'; low.frequency.value = dull; low.Q.value = -.8;
    if (pan.pan) pan.pan.value = side;
    low.connect(pan); pan.connect(master);
    return { low, pan };
  }
  // Camera-relative stereo. Preserve transients in the stadium-wide view and
  // let the followed car lead the mix. Large hits carry farther than engines.
  function place(ear, p) {
    if (!p || !ear) return [1, 0, 0];
    const x = p[0] - ear.p[0], y = p[1] - ear.p[1], z = p[2] - ear.p[2];
    const dist = Math.hypot(x, y, z) || 1, rel = dist / Math.max(ear.ref, 850);
    const side = (x * ear.R[0] + y * ear.R[1] + z * ear.R[2]) / (dist * ear.sinX);
    return [Math.min(1, 1.12 / (1 + rel ** 1.45)), Math.max(-.9, Math.min(.9, side)), Math.max(1200, 15500 / (1 + .48 * rel))];
  }
  function source(buffer, level, out) {
    const s = ctx.createBufferSource(), g = gain(level);
    s.buffer = buffer; s.connect(g); g.connect(out);
    return { s, g };
  }
  function drop(q, fade = .022) {
    const now = ctx.currentTime;
    q.g.gain.setTargetAtTime(0, now, fade);
    q.s.stop(now + 5 * fade);
    live.delete(q);
  }
  function fire(name, level, side, dull, rate, slot) {
    if (name === 'unlight') for (const q of live) if (q.slot === slot && q.name === 'light') drop(q);
    const b = bank[name];
    if (!b || !(level > .022)) return;
    // Limit simultaneous impacts even while fast-forwarding through a pile-up.
    if (live.size >= 16) {
      const least = [...live].reduce((a, b) => a.level < b.level ? a : b);
      if (least.level > level && dull) return;
      drop(least, .01);
    }
    const fx = dull && spatial(dull, side), q = source(b, level, fx ? fx.low : master);
    Object.assign(q, { name, slot, level });
    q.s.playbackRate.value = rate;
    q.s.onended = () => { live.delete(q); q.g.disconnect(); if (fx) { fx.low.disconnect(); fx.pan.disconnect(); } };
    live.add(q); q.s.start();
  }
  function play(e, ear, emit = fire) {
    const k = e.gain, name = e.kind === 'hit' ? (k < .4 ? 'hit0' : 'hit1') : e.kind;
    if (name === 'go' || name === 'end') return emit(name, MIX[name], 0, 0, 1);
    if (name === 'goal') {
      emit('goal', MIX.goal, 0, 0, 1); emit('cheer', MIX.cheer, 0, 0, 1);
      return;
    }
    const [near, side, dull] = place(ear, e.p);
    const distance = e.kind === 'hit' || name === 'demo' ? Math.sqrt(near) : near;
    const rate = ear ? 1 + .012 * Math.sin(e.f * 12.3 + e.slot) : 1;
    emit(name, MIX[name] * distance * (.28 + .72 * k), side, dull, rate, e.slot);
  }
  function spin(name, out, offset = 0) {
    const b = bank['loop:' + name], q = source(b, 0, out);
    q.s.loop = true; q.s.start(0, (offset * .239) % b.duration);
    return q;
  }
  const LOOPS = ['idle', 'revs', 'boost', 'tyres', 'wind'];
  function startCar(slot, side, dull) {
    const v = spatial(dull, side);
    v.loops = LOOPS.map(name => spin(name, v.low, slot));
    v.speed = 0;
    voices.set(slot, v);
    return v;
  }
  function stopCar(v, slot) {
    for (const q of v.loops) drop(q);
    v.loops[0].s.onended = () => { v.low.disconnect(); v.pan.disconnect(); };
    voices.delete(slot);
  }
  function stopLoops() {
    voices.forEach(stopCar);
    if (crowd) { drop(crowd, .06); crowd = null; }
  }
  function hush() {
    stopLoops(); live.forEach(q => drop(q)); active = false; lastKey = null;
  }
  function engines(s, previous) {
    // Up to three persistent engines. Hysteresis keeps cars at similar
    // distances from trading voices every frame. All six still get events.
    const audible = [];
    for (const c of s.cars) if (!c.gone) {
      const [near, side, dull] = place(s.ear, c.p);
      const focus = c.slot === s.ear.pov;
      const rank = near * (previous.has(c.slot) ? 1.13 : 1) + (focus ? 2 : 0);
      if (near > .035 || focus) audible.push({ c, near, side, dull, rank, focus });
    }
    audible.sort((a, b) => b.rank - a.rank);
    if (audible.length > 3) audible.length = 3;
    for (const a of audible) {
      const { c, focus, near } = a;
      const loud = focus ? 1 : near * .61;
      const rev = clamp(c.speed / 2350 + (c.boosting ? .065 : 0)), full = rev * rev * (3 - 2 * rev);
      const accel = clamp((c.speed - (previous.get(c.slot)?.speed || 0)) / 55);
      a.rpm = (1 + 2 * rev) * (1 + .009 * (c.slot - 2));
      a.fades = [.065, .065, c.boosting ? .04 : .07, .045, .12];
      a.levels = [
        loud * MIX.idle * (1 - full),
        loud * MIX.revs * full * (.78 + .22 * accel),
        c.boosting ? loud * MIX.boost : 0,
        c.ground ? loud * MIX.tyres * clamp((c.slide + (c.brake ? c.speed * .27 : 0) - 290) / 700) : 0,
        c.ground ? 0 : loud * MIX.wind * clamp(c.speed / 1600)
      ];
    }
    const danger = clamp((Math.abs(s.ball[1]) - 3100) / 1900) * clamp(1 - Math.abs(s.ball[0]) / 2600);
    return { audible, ambience: MIX.crowd * (.57 + .43 * danger) };
  }
  function motors(s, now) {
    const { audible, ambience } = engines(s, voices);
    voices.forEach((v, slot) => { if (!audible.some(a => a.c.slot === slot)) stopCar(v, slot); });
    for (const { c, side, dull, rpm, levels, fades } of audible) {
      const v = voices.get(c.slot) || startCar(c.slot, side, dull);
      v.speed = c.speed;
      v.loops[0].s.playbackRate.setTargetAtTime(rpm, now, .075);
      v.loops[1].s.playbackRate.setTargetAtTime(rpm / 3, now, .075);
      v.loops.forEach((q, i) => q.g.gain.setTargetAtTime(levels[i], now, fades[i]));
      v.low.frequency.setTargetAtTime(dull, now, .08);
      if (v.pan.pan) v.pan.pan.setTargetAtTime(side, now, .045);
    }
    if (!crowd) crowd = spin('crowd', master);
    crowd.g.gain.setTargetAtTime(ambience, now, .3);
  }
  function watch() {
    watchdog=null;
    if (!active) return;
    if (performance.now()-stamp>500) quiet();
    else watchdog=setTimeout(watch,300);
  }
  function frame(s) {
    if ((!on && !capture) || !bank || ctx?.state !== 'running' || document.hidden) return;
    stamp = performance.now();
    if (!s.playing && !s.ended) { if (active) hush(); return; }
    if (s.hold && !s.ended && active && lastT === s.t) { if (voices.size) stopLoops(); return; }
    const fresh = lastKey !== s.key, step = s.t - lastT;
    if (fresh || step < 0 || step > Math.max(9, s.fps * .12 * (s.speed || 1))) {
      hush();
      next = 0;
      // A fresh start includes the first call. A seek never replays old cues.
      if (s.t > 0) while (next < s.events.length && (s.events[next].f < s.t || (s.hold && s.events[next].f === s.t))) next++;
    }
    if (!watchdog) watchdog=setTimeout(watch,600);
    active = true; lastKey = s.key; lastT = s.t;
    while (next < s.events.length && s.events[next].f <= s.t) play(s.events[next++], s.ear);
    if (s.ended || s.hold) {
      stopLoops();
      if (s.ended) { active = false; lastKey = null; }
    } else motors(s, ctx.currentTime);
  }
  function seek() { preview++; hush(); }
  function quiet() {
    seek();
    clearTimeout(sleep);
    if (ctx) sleep = setTimeout(() => {
      if (!active && !live.size && ctx.state === 'running') ctx.suspend().catch(() => {});
    }, 400);
  }
  async function test(kind, level) {
    if (!on) return;
    const id = ++preview;
    await unlock();
    if (!bank || !on || preview !== id) return;
    hush();
    if (!kind.startsWith('loop:')) return play({ kind, gain: level, slot: -1 });
    const name = kind.slice(5), q = spin(name, master), t = ctx.currentTime;
    q.level = MIX[name] * level; live.add(q);
    q.g.gain.setTargetAtTime(q.level, t, .02); q.g.gain.setTargetAtTime(0, t + 2, .045);
    q.s.onended = () => { q.g.disconnect(); live.delete(q); }; q.s.stop(t + 2.3);
  }
  // Route only the replay mix into the optional real-time video export.
  // The microphone is never requested. Restore the speaker on every exit.
  async function beginCapture() {
    const ready=unlock(true);
    if (ctx && ctx.state!=='running') await ctx.resume();
    await ready;
    if (!bank || ctx.state!=='running' || !ctx.createMediaStreamDestination)
      throw Error('Audio export unavailable. Try saving without sound.');
    seek();
    capture=ctx.createMediaStreamDestination();
    speaker.gain.cancelScheduledValues(ctx.currentTime);
    speaker.gain.value=0;
    comp.connect(capture);
    return capture.stream.getAudioTracks()[0];
  }
  function endCapture() {
    if (!capture) return;
    capture.stream.getTracks().forEach(t=>t.stop());
    comp.disconnect(capture); capture=null;
    speaker.gain.setValueAtTime(1,ctx.currentTime+.3);
    quiet();
  }
  function set(flag) {
    on = !!flag; localStorage.setItem('rl-sound', on ? '1' : '0');
    if (on) unlock(); else quiet();
  }
  return { plan, unlock, frame, set, quiet, seek, test, offline, beginCapture, endCapture, on: () => on,
    can: () => !!(window.AudioContext || window.webkitAudioContext),
    ready: () => loading, probe: () => ({ ctx, master, loops: voices.size * 5 + (crowd ? 1 : 0), live: live.size }),
    built: () => Object.keys(bank || {}) };
})();
