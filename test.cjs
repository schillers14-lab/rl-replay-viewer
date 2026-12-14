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
