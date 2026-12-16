'use strict';
// Run the shipped sampler and event planner in
// Node with a minimal page shell. No server, browser or external packages.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const noop = () => {};
const element = { style: {}, addEventListener: noop, setAttribute: noop, classList: { toggle: noop } };
const page = vm.createContext({
  document: { getElementById: () => element, querySelectorAll: () => [], addEventListener: noop },
  window: { addEventListener: noop }, localStorage: { getItem: key => key === 'rl-sound' ? '0' : null }, navigator: {},
  getComputedStyle: () => ({}), innerWidth: 844, innerHeight: 390, TextDecoder, URLSearchParams, location:{search:""}, setInterval: noop
});
for (const name of ['sound.js', 'arena3d.js', 'video.js']) vm.runInContext(read(name), page, {filename:name});
const script = read('index.html').split('<script>').at(-1).split('</script>')[0];
vm.runInContext(script, page, {filename:'index.html'});
const {decodeGame, prepare, sample, ballCam, sceneOf} = page;

const data=JSON.parse(read('sample.json'));
prepare(data);
const pose=sample(data, 4.5);
assert.equal(pose.cars.length,6);
assert.equal(data.names[0],'Comet');
assert.ok(ballCam(data,pose,0,16/9).eye.every(Number.isFinite));
assert.deepEqual(sceneOf(data,pose),sceneOf(data,sample(data,4.5)));
const arena = vm.runInContext('Arena3D', page);
vm.runInContext('V', page).d = data;
const drawing = {
  beginPath:noop, moveTo:noop, lineTo:noop, closePath:noop, arcTo:noop, arc:noop,
  fill:noop, stroke:noop, scale:noop, save:noop, restore:noop,
  createLinearGradient:() => ({addColorStop:noop}), measureText:s => ({width:s.length*7})
};
page.document.createElement = type => {
  assert.equal(type, 'canvas');
  const sprite = {getContext:() => ({...drawing, fillText:text => {sprite.text=text;}})};
  return sprite;
};
function render(cars, ball=[0,1000,-600], w=390, h=844, k=1) {
  const cam = {...arena.frameOf([0,1,0]), eye:[0,0,0], fovY:Math.PI/2, near:1, far:36000};
  const output = [];
  const g = {...drawing, globalAlpha:1, drawImage(sprite,x,y,width,height) {
    output.push({sprite, box:[x,y,width,height], alpha:this.globalAlpha});
  }};
  page.plates(g,w,h,{cars,ball,at:0},arena.viewProj(cam,w/h),-1,k);
  return output;
}
const car = (slot,depth,x=0) => ({slot,team:+(slot>=3),p:[x,depth,0],boost:40});
const near = car(0,4200), far = car(4,8000);
const [alone] = render([far]);
assert.equal(alone.sprite.text, 'ORBIT');
for (const x of [-700,-100,0,100,700]) {
  const visible = render([car(0,4200,x), far, {...car(1,3000),gone:true}, car(2,-50)]);
  assert.deepEqual(visible.map(v=>v.sprite.text), ['ORBIT','COMET']);
  assert.equal(visible[0].sprite,alone.sprite);
  assert.deepEqual(visible[0].box,alone.box);
}
const crowded = render([near,far], [0,1000,43]);
assert.deepEqual(crowded[0].box,alone.box);
assert.ok(crowded[0].alpha>0 && crowded[0].alpha<1);
assert.ok(Math.abs(crowded[0].box[1]-crowded[1].box[1])<crowded[0].box[3]);
// Stable ties, the original distance thresholds, and the larger video-export scale.
assert.deepEqual(render([far,car(0,8000)]),render([car(0,8000),far]));
for (const depth of [1200,3300,3500,5500,5900,11000]) {
  assert.equal(render([car(4,depth)])[0].sprite,alone.sprite);
  assert.equal(render([car(4,depth)],undefined,1920,1080,2.25)[0].sprite,alone.sprite);
}

// The export checkbox controls the track independently of the playback speaker.
const audioInput = read('index.html').match(/<input\b[^>]*id="recAudio"[^>]*>/)[0];
const controls = {recAudio:{checked:/\bchecked\b/.test(audioInput)}, recAudioRow:{hidden:false}};
page.document.getElementById = id => controls[id] || element;
assert.equal(vm.runInContext('Sound.on()', page), false);
assert.equal(page.recPlan().audio, true);
controls.recAudio.checked = false;
assert.equal(page.recPlan().audio, false);
controls.recAudio.checked = true;
controls.recAudioRow.hidden = true;
assert.equal(page.recPlan().audio, false);

// Export at the original frame rate, with the speed captured when export starts.
const {V, REC, SPEEDS, GOAL_HOLD} = vm.runInContext('({V, REC, SPEEDS, GOAL_HOLD})', page);
function planAt(speed) {
  V.speed = SPEEDS.indexOf(speed);
  assert.notEqual(V.speed, -1);
  return page.recPlan();
}
for (const speed of [0.25, 0.5, 1, 2, 4]) {
  const plan = planAt(speed);
  assert.equal(plan.fps, data.fps);
  assert.equal(plan.frames, Math.ceil(data.frames / speed));
  V.speed = 0;
  const st = page.recSample(data, plan, 1);
  assert.equal(st.at, speed);
  assert.deepEqual(st.ball, sample(data, speed).ball);
  assert.equal(page.audioState({pov:-1}, st, {eye:[0,0,100],fovY:1}, 1, true, false, plan.speed).speed, speed);
}
controls.recAudioRow.hidden = false;
for (const speed of [0.25, 4]) {
  const plan = planAt(speed);
  assert.equal(plan.frames, Math.ceil(data.frames / speed) + data.fps);
  assert.equal(page.recSample(data, plan, plan.frames - 1).at, data.frames - 1);
}

// Goals can fall between output frames. Keep both pauses on the replay clock.
const match = V.d = {...data, goals:[{f:9}, {f:31}]};
const hold = Math.round(GOAL_HOLD * data.fps);
controls.recAudio.checked = false;
const fast = planAt(4);
assert.equal(fast.frames, Math.ceil((data.frames + 2 * hold) / 4));
assert.equal(page.recSample(match, fast, 3).at, 9);
assert.equal(page.recSample(match, fast, 3).hold, 3 / data.fps);
assert.equal(page.recSample(match, fast, 26).at, 104 - 2 * hold);

REC.part = 'goal';
V.t = 15.75;
const slow = planAt(0.5);
assert.equal(slow.frames, (31 - 15 + 1 + hold) * 2);
assert.equal(page.recSample(match, slow, 1).at, 15.5);
assert.equal(page.recSample(match, slow, 33).hold, 0.5 / data.fps);
const last = page.recSample(match, slow, slow.frames - 1);
assert.equal(last.at, 31);
assert.equal(last.hold, hold / data.fps);

// A mobile encoder can supply an entire ES_Descriptor instead of raw AAC config.
const movie = vm.runInNewContext(read('video.js').replace('return { make, plan };','return movie;')+'\nVideo', {Blob});
const descriptor = Buffer.from('038080802200000004808080144014001800000000000000000005808080021190068080800102','hex');
async function checkAudio(description) {
  const mux = movie({width:1280,height:720,fps:120,frames:1},{audio:'aac',rate:48000});
  const chunk = {type:'key',timestamp:0,byteLength:1,copyTo:dst=>dst.fill(1)};
  mux.video(chunk,{decoderConfig:{description:new Uint8Array([1,2])}});
  mux.audio(chunk,{decoderConfig:{description}});
  const bytes=Buffer.from(await mux.finish().blob.arrayBuffer());
  const esds=bytes.indexOf('esds');
  assert.ok(esds>0);
  assert.equal(bytes.subarray(esds+28,esds+32).toString('hex'),'05021190');
}
Promise.all([descriptor, new Uint8Array([0x11,0x90]), undefined].map(checkAudio))
  .catch(e=>{console.error(e);process.exitCode=1;});
