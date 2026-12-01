const test = require('node:test');
const assert = require('node:assert/strict');
const { createReceiverPlayer } = require('../plugin/receiver-player.js');

function setup(label = 'dlna-receiver-test') {
  const listeners = {}, events = {}, calls = [], messages = [];
  const status = { idle: true, paused: true, position: 0, duration: 0 };
  const options = { volume: 35, mute: false, 'loop-file': 'no', 'loop-playlist': 'no' };
  const api = {
    global: { getLabel: () => label, onMessage: (name, fn) => { listeners[name] = fn; }, postMessage: (name, data) => messages.push({ name, data }) },
    event: { on: (name, fn) => { events[name] = fn; } },
    core: { status, open: url => { calls.push(['open', url]); status.idle = false; }, pause: () => { calls.push(['pause']); status.paused = true; }, resume: () => { calls.push(['play']); status.paused = false; }, stop: () => { calls.push(['stop']); status.idle = true; }, seekTo: seconds => { calls.push(['seek', seconds]); status.position = seconds; } },
    mpv: { getNumber: key => options[key], getFlag: key => options[key], set: (key, value) => { options[key] = value; calls.push(['set', key, value]); } },
    playlist: { list: () => [], playNext: () => calls.push(['next']), playPrevious: () => calls.push(['previous']) }
  };
  const dispose = createReceiverPlayer(api);
  return { api, calls, messages, options, status, dispose, send: (command, args = {}, id = '1') => listeners['receiver-command']({ id, command, arguments: args }), events };
}

test('receiver hooks never attach to ordinary or directory playback windows', () => {
  for (const label of [null, 'dlna-directory-test']) {
    const env = setup(label);
    assert.deepEqual(Object.keys(env.events), []);
  }
});

test('SetURI stores media stopped and Play opens only the dedicated receiver', () => {
  const env = setup();
  env.send('setURI', { url: 'http://nas/movie.mp4', title: 'Movie' });
  assert.equal(env.calls.some(call => call[0] === 'open'), false);
  env.send('play', {}, '2');
  assert.deepEqual(env.calls.find(call => call[0] === 'open'), ['open', 'http://nas/movie.mp4']);
  env.send('pause', {}, '3');
  assert.ok(env.calls.some(call => call[0] === 'pause'));
  env.dispose();
});

test('rejects non-HTTP URIs and invalid volume before native effects', () => {
  const env = setup();
  env.send('setURI', { url: 'file:///etc/passwd' });
  env.send('setVolume', { volume: 500 }, '2');
  assert.equal(env.calls.length, 0);
  assert.equal(env.messages.filter(message => message.name === 'receiver-result').every(message => message.data.ok === false), true);
  env.dispose();
});

test('encoded spaces and Chinese filenames remain controlled after file-loaded', () => {
  const env = setup();
  const url = 'http://nas/%E7%94%B5%E5%BD%B1/a%20b.mp4';
  env.send('setURI', { url }); env.send('play', {}, '2');
  env.status.url = decodeURIComponent(url);
  env.events['mpv.file-loaded']();
  env.send('pause', {}, '3');
  const response = env.messages.findLast(message => message.name === 'receiver-result');
  assert.equal(response.data.ok, true);
  assert.equal(env.messages.some(message => message.name === 'receiver-detached'), false);
  env.dispose();
});

test('opening local media immediately blocks remote commands and service-stop effects', () => {
  const env = setup();
  env.send('setURI', { url: 'http://nas/movie.mp4' }); env.send('play', {}, '2');
  env.status.url = 'file:///shared/private-local-file.mp4';
  const before = env.calls.length;
  env.send('pause', {}, '3');
  assert.equal(env.calls.length, before);
  assert.equal(env.messages.some(message => message.name === 'receiver-detached'), true);
  env.dispose(true);
  assert.equal(env.calls.length, before);
});

test('service-stop alone never stops a local file that reused the receiver window', () => {
  const env = setup();
  env.send('setURI', { url: 'http://nas/movie.mp4' }); env.send('play', {}, '2');
  env.status.url = 'file:///shared/private-local-file.mp4';
  const before = env.calls.length;
  env.dispose(true);
  assert.equal(env.calls.length, before);
});

test('late previous URI load does not detach the next legitimate remote selection', () => {
  const env = setup();
  const first = 'http://nas/first.mp4', second = 'http://nas/second.mp4';
  env.send('setURI', { url: first }); env.send('play', {}, '2');
  env.status.url = first;
  env.send('setURI', { url: second }, '3');
  env.events['mpv.file-loaded']();
  env.send('play', {}, '4');
  env.status.url = second;
  env.events['mpv.file-loaded']();
  assert.equal(env.messages.some(message => message.name === 'receiver-detached'), false);
  assert.equal(env.calls.filter(call => call[0] === 'open').at(-1)[1], second);
  env.dispose();
});

test('pending local URL blocks commands while native path still shows previous remote media', () => {
  const env = setup();
  const url = 'http://nas/movie.mp4';
  env.send('setURI', { url }); env.send('play', {}, '2');
  env.api.mpv.getString = () => url;
  env.status.url = 'file:///shared/new-local.mp4';
  const before = env.calls.length;
  env.send('stop', {}, '3');
  env.dispose(true);
  assert.equal(env.calls.length, before);
});
