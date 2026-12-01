const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerPlaylist } = require('../plugin/player-playlist.js');

const entries = ['a', 'b', 'c'].map(id => ({ id, url: 'http://nas/' + id + '.mp4', title: id }));
function setup(loaded = true, label = 'dlna-directory-1') {
  const listeners = {}, events = {}, commands = [], messages = [];
  let queue = loaded ? [{ filename: entries[1].url }] : [];
  let cached = queue.map(item => ({ ...item }));
  const selectedURL = entries[1].url;
  const api = {
    global: { getLabel: () => label, onMessage: (name, fn) => { listeners[name] = fn; }, postMessage: (name, data) => messages.push({ name, data }) },
    event: { on: (name, fn) => { events[name] = fn; } },
    playlist: {
      list: () => cached.map(item => ({ ...item })),
      add: (url, at) => {
        commands.push(['add', [url, at]]);
        cached = queue.map(item => ({ ...item })); // IINA refreshes before appending.
        const urls = Array.isArray(url) ? url : [url];
        queue.splice(at < 0 ? queue.length : at, 0, ...urls.map(filename => ({ filename })));
        return true;
      },
      move: (from, to) => {
        if (from >= cached.length || to >= cached.length) return false;
        commands.push(['move', [from, to]]);
        queue.splice(from < to ? to - 1 : to, 0, queue.splice(from, 1)[0]);
        return true;
      }
    },
    mpv: {
      getNative: name => { assert.equal(name, 'playlist'); return queue.map(item => ({ ...item })); },
      set: () => { throw new Error('Native playback settings must not be changed'); },
      command: (name, args) => {
        commands.push([name, args]);
        if (name === 'loadfile' && args[1] === 'append') queue.push({ filename: args[0] });
        else if (name === 'playlist-move') queue.splice(Number(args[1]), 0, queue.splice(Number(args[0]), 1)[0]);
        else throw new Error('Unexpected native command: ' + name);
      }
    },
    console: { log: () => {} }
  };
  createPlayerPlaylist(api);
  return { api, listeners, events, commands, messages, queue: () => queue, loaded: () => { queue = [{ filename: selectedURL }]; cached = queue.map(item => ({ ...item })); }, payload: { label, entries, selectedIndex: 1, expiresAt: Date.now() + 60000 } };
}

test('installs the directory in native playlist order without restarting clicked video or changing settings', () => {
  const env = setup();
  env.listeners['directory-playlist'](env.payload);
  assert.deepEqual(env.queue().map(item => item.filename), entries.map(entry => entry.url));
  assert.deepEqual(env.commands, [
    ['add', [[entries[0].url, entries[2].url], -1]],
    ['add', [[], -1]],
    ['move', [1, 0]],
    ['add', [[], -1]]
  ]);
  assert.deepEqual(env.api.playlist.list().map(entry => entry.filename), entries.map(entry => entry.url));
  assert.equal(env.messages[0].data.ok, true);
  assert.deepEqual(Object.keys(env.events), ['mpv.file-loaded']);
});

test('waits for native initial playlist and installs exactly once across subsequent files/messages', () => {
  const env = setup(false);
  env.listeners['directory-playlist'](env.payload);
  assert.equal(env.commands.length, 0);
  env.loaded();
  env.events['mpv.file-loaded']();
  env.events['mpv.file-loaded']();
  env.listeners['directory-playlist'](env.payload);
  assert.equal(env.commands.length, 4);
  assert.equal(env.messages.length, 1);
});

test('does not register hooks for ordinary IINA player instances', () => {
  const env = setup(true, null);
  assert.deepEqual(Object.keys(env.listeners), []);
  assert.deepEqual(Object.keys(env.events), []);
});

test('rejects unsafe sibling URLs before changing the player queue', () => {
  const env = setup();
  env.listeners['directory-playlist']({ ...env.payload, entries: [entries[0], { ...entries[1], url: 'file:///tmp/a' }] });
  assert.equal(env.commands.length, 0);
  assert.equal(env.messages[0].data.ok, false);
});

test('reports a native queue failure to the browser', () => {
  const env = setup();
  env.api.playlist.add = () => { throw new Error('native failure'); };
  env.listeners['directory-playlist'](env.payload);
  assert.equal(env.messages[0].data.ok, false);
  assert.match(env.messages[0].data.error, /native failure/);
});

test('first and last selected items retain full native order and contain no duplicate current item', () => {
  for (const selectedIndex of [0, 2]) {
    const env = setup();
    env.payload.selectedIndex = selectedIndex;
    // Start the native queue with the selected URL for this scenario.
    env.queue()[0].filename = entries[selectedIndex].url;
    env.listeners['directory-playlist'](env.payload);
    assert.equal(env.messages[0].data.ok, true);
    assert.deepEqual(env.queue().map(entry => entry.filename), entries.map(entry => entry.url));
  }
});

test('does not overwrite a player playlist already changed by the user or another plugin', () => {
  const env = setup();
  env.queue().push({ filename: 'http://user/own.mp4' });
  env.listeners['directory-playlist'](env.payload);
  assert.equal(env.commands.length, 0);
  assert.equal(env.messages[0].data.ok, false);
});

test('detects silent native add failures instead of acknowledging an incomplete queue', () => {
  const env = setup();
  env.api.playlist.add = () => undefined;
  env.listeners['directory-playlist'](env.payload);
  assert.equal(env.messages[0].data.ok, false);
});

test('expired initialization cannot modify a player after the browser has timed out', () => {
  const env = setup(false);
  env.listeners['directory-playlist']({ ...env.payload, expiresAt: Date.now() - 1 });
  env.loaded();
  env.events['mpv.file-loaded']();
  assert.equal(env.commands.length, 0);
  assert.equal(env.messages[0].data.ok, false);
});

test('large directory uses a constant number of native calls and leaves IINA cached order synchronized', () => {
  const env = setup();
  const movies = Array.from({ length: 1000 }, (_, id) => ({ id: String(id), url: 'http://nas/' + id + '.mp4' }));
  env.queue()[0].filename = movies[500].url;
  env.listeners['directory-playlist']({ ...env.payload, entries: movies, selectedIndex: 500 });
  assert.equal(env.messages[0].data.ok, true);
  assert.ok(env.commands.length <= 5);
  assert.deepEqual(env.api.playlist.list().map(entry => entry.filename), movies.map(entry => entry.url));
});
