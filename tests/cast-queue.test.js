const test = require('node:test');
const assert = require('node:assert/strict');
let createCastQueues;
try { ({ createCastQueues } = require('../plugin/cast-queue.js')); } catch (_) {}
const entries = ['one', 'two', 'three'].map(title => ({ url: `http://nas/${title}.mp4`, title, mimeType: 'video/mp4' }));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function setup(extra = {}) {
  const calls = [];
  let state = {};
  const queues = createCastQueues({ cast: async (r, item) => { calls.push([r, item.title]); }, status: async () => state, pollIntervalMs: 0, ...extra });
  return { queues, calls, state: value => { state = value; } };
}
const playing = (position = '00:09:59', duration = '00:10:00', uri = entries[0].url) => ({ CurrentTransportState: 'PLAYING', RelTime: position, TrackDuration: duration, TrackURI: uri });

test('casts in order with previous/next bounds and public snapshots without URLs', async () => {
  assert.equal(typeof createCastQueues, 'function');
  const { queues, calls } = setup();
  await queues.start('tv', entries, 'Folder');
  await assert.rejects(queues.previous('tv'), { code: 'queueBoundary' });
  await queues.next('tv'); await queues.previous('tv');
  assert.deepEqual(calls, [['tv', 'one'], ['tv', 'two'], ['tv', 'one']]);
  const snapshot = queues.snapshot('tv');
  assert.equal(snapshot.title, 'Folder'); assert.equal(snapshot.index, 0); assert.equal(snapshot.count, 3); assert.equal(snapshot.active, true);
  assert.deepEqual(snapshot.titles, ['one', 'two', 'three']); assert.equal(JSON.stringify(snapshot).includes('http'), false);
  queues.dispose();
});

test('rejects empty, oversized, local, malformed and credential-bearing media before casting', async () => {
  const { queues, calls } = setup();
  for (const invalid of [[], Array(10001).fill(entries[0]), [{ url: '/tmp/a', title: 'a' }], [{ url: 'file:///tmp/a', title: 'a' }], [{ url: 'http://nas/a', title: '' }], [{ url: 'http://user:' + 'pass@nas/a', title: 'a' }]]) {
    await assert.rejects(queues.start('tv', invalid), { code: 'invalidQueue' });
  }
  assert.equal(calls.length, 0); queues.dispose();
});

test('auto advances only after playing near known end then stopped and finishes final entry', async () => {
  const { queues, calls, state } = setup(); await queues.start('tv', entries.slice(0, 2));
  state({ CurrentTransportState: 'STOPPED' }); await queues.poll('tv'); assert.equal(calls.length, 1);
  state(playing()); await queues.poll('tv');
  state({ CurrentTransportState: 'STOPPED', TrackURI: entries[0].url }); await queues.poll('tv');
  assert.equal(queues.snapshot('tv').index, 1); assert.equal(calls.length, 2);
  state(playing('00:00:59', '00:01:00', entries[1].url)); await queues.poll('tv');
  state({ CurrentTransportState: 'STOPPED', TrackURI: entries[1].url }); await queues.poll('tv');
  assert.equal(queues.snapshot('tv').active, false); assert.equal(calls.length, 2); queues.dispose();
});

test('unknown duration and early stopped never speculate about completion', async () => {
  const { queues, calls, state } = setup(); await queues.start('tv', entries);
  state(playing('00:00:20', '00:00:00')); await queues.poll('tv');
  assert.equal(queues.snapshot('tv').autoAdvance, 'unknownDuration');
  state({ CurrentTransportState: 'STOPPED' }); await queues.poll('tv');
  state(playing('00:00:10')); await queues.poll('tv');
  state({ CurrentTransportState: 'STOPPED' }); await queues.poll('tv');
  assert.equal(calls.length, 1); queues.dispose();
});

test('own stop and pause suppress auto advance until play explicitly resumes', async () => {
  for (const action of ['pause', 'stop']) {
    const { queues, calls, state } = setup(); await queues.start('tv', entries);
    state(playing()); await queues.poll('tv'); queues.manual('tv', action);
    state({ CurrentTransportState: 'STOPPED' }); await queues.poll('tv'); assert.equal(calls.length, 1);
    queues.manual('tv', 'play');
    state(playing()); await queues.poll('tv'); state({ CurrentTransportState: 'STOPPED' }); await queues.poll('tv');
    assert.equal(calls.length, 2); queues.dispose();
  }
});

test('externally selected URI detaches queue without overriding remote content', async () => {
  const { queues, calls, state } = setup(); await queues.start('tv', entries);
  state(playing('00:09:59', '00:10:00', 'http://other/movie')); await queues.poll('tv');
  assert.equal(queues.snapshot('tv').active, false); assert.equal(queues.snapshot('tv').errorCode, 'queueDetached');
  await assert.rejects(queues.next('tv'), { code: 'queueInactive' }); assert.equal(calls.length, 1); queues.dispose();
});

test('same-renderer operations serialize while other renderers proceed independently', async () => {
  const gate = deferred(); const observed = [];
  const { queues } = setup({ cast: async (r, item) => { observed.push([r, item.title]); if (r === 'a' && item.title === 'one') await gate.promise; } });
  const first = queues.start('a', entries); const next = queues.next('a');
  await queues.start('b', entries); assert.deepEqual(observed, [['a', 'one'], ['b', 'one']]);
  gate.resolve(); await Promise.all([first, next]); assert.equal(queues.snapshot('a').index, 1); queues.dispose();
});

test('replacing or clearing an in-flight queue ignores stale success and error', async () => {
  const gate = deferred();
  const { queues } = setup({ cast: async (_r, item) => { if (item.title === 'one') await gate.promise; } });
  const first = queues.start('tv', entries); await Promise.resolve();
  const second = queues.start('tv', [entries[1]], 'New'); gate.resolve(); await Promise.all([first, second]);
  assert.equal(queues.snapshot('tv').title, 'New'); assert.equal(queues.snapshot('tv').count, 1);
  queues.clear('tv'); assert.equal(queues.snapshot('tv').active, false); queues.dispose();
});

test('status polls never overlap and stale poll cannot advance replacement queue', async () => {
  const gate = deferred(); let count = 0;
  const { queues, calls } = setup({ status: async () => { count++; return gate.promise; } });
  await queues.start('tv', entries); const a = queues.poll('tv'); const b = queues.poll('tv');
  await Promise.resolve(); assert.equal(count, 1);
  const replacement = queues.start('tv', [entries[1]]); gate.resolve(playing()); await Promise.all([a, b, replacement]);
  assert.equal(calls.length, 2); assert.equal(queues.snapshot('tv').autoAdvance, 'singleItem'); queues.dispose();
});

test('adapter failures expose safe actionable errors without leaking media URLs', async () => {
  const { queues } = setup({ cast: async () => { throw new Error('http://secret/resource'); } });
  await assert.rejects(queues.start('tv', entries), { code: 'queueCastFailed' });
  const snapshot = queues.snapshot('tv'); assert.equal(snapshot.errorCode, 'queueCastFailed'); assert.ok(snapshot.error); assert.equal(JSON.stringify(snapshot).includes('secret'), false);
  queues.dispose(); await assert.rejects(queues.start('tv', entries), { code: 'queueDisposed' });
});

test('previous-track transition tolerates the old URI until the selected item begins', async () => {
  const {queues,state}=setup();
  await queues.start('tv',entries); await queues.next('tv'); await queues.previous('tv');
  state(playing('00:00:01','00:10:00',entries[1].url)); await queues.poll('tv');
  assert.equal(queues.snapshot('tv').active,true);
  state(playing('00:00:02','00:10:00',entries[0].url)); await queues.poll('tv');
  assert.equal(queues.snapshot('tv').index,0); queues.dispose();
});

test('completed folder queues can manually return to an earlier item', async () => {
  const {queues,state}=setup();
  await queues.start('tv',entries.slice(0,2)); await queues.next('tv');
  state(playing('00:00:59','00:01:00',entries[1].url)); await queues.poll('tv');
  state({CurrentTransportState:'STOPPED',TrackURI:entries[1].url}); await queues.poll('tv');
  assert.equal(queues.snapshot('tv').active,false);
  await queues.previous('tv');
  assert.equal(queues.snapshot('tv').index,0); assert.equal(queues.snapshot('tv').active,true); queues.dispose();
});
