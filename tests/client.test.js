const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('../plugin/ui/client.js');

test('concurrent requests resolve only their own matching replies', async () => {
  let receive;
  const sent = [];
  const client = createClient({ onMessage: (_, fn) => { receive = fn; }, postMessage: (_, data) => sent.push(data) });
  const first = client.request('browse', { objectID: '0' });
  const second = client.request('describe', { location: 'nas' });
  receive({ id: sent[1].id, result: { name: 'NAS' } });
  receive({ id: sent[0].id, error: 'No Such Object' });
  assert.deepEqual(await second, { name: 'NAS' });
  await assert.rejects(first, /No Such Object/);
  receive({ id: sent[0].id, result: 'late duplicate' });
});

test('a lost native reply times out and a late reply cannot revive it', async () => {
  let receive;
  let id;
  const client = createClient({ onMessage: (_, fn) => { receive = fn; }, postMessage: (_, data) => { id = data.id; } });
  await assert.rejects(client.request('browse', {}, 5), /timed out/);
  assert.doesNotThrow(() => receive({ id, result: {} }));
});

test('encoded native replies preserve Unicode and template characters', async () => {
  let receive;
  let requestID;
  const client = createClient({ onMessage: (_, fn) => { receive = fn; }, postMessage: (_, request) => { requestID = request.id; } });
  const waiting = client.request('browse');
  const title = '电影 `${1 + 2}` 🎬';
  receive({ id: requestID, encoded: encodeURIComponent(JSON.stringify({ id: requestID, result: { title } })) });
  assert.deepEqual(await waiting, { title });
});

test('both discovery roles time out after ten seconds without changing directory playback budgets', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const timers = [];
  const context = vm.createContext({ module: { exports: {} }, setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; }, clearTimeout: () => {} });
  vm.runInContext(fs.readFileSync('plugin/ui/client.js', 'utf8'), context);
  const client = context.module.exports.createClient({ onMessage: () => {}, postMessage: () => {} });
  const requests = ['discover', 'renderers', 'play'].map(action => client.request(action));
  assert.deepEqual(timers.map(timer => timer.delay), [10000, 10000, 180000]);
  const checks = requests.map(request => assert.rejects(request, /timed out/));
  timers.forEach(timer => timer.callback());
  await Promise.all(checks);
});
