const test = require('node:test');
const assert = require('node:assert/strict');
const { executeHelper } = require('../plugin/helper-output.js');

test('helper output completes both discovery roles while IINA exec promises are blocked by serve', async () => {
  const exec = (_path, args, _cwd, stdout) => {
    const result = args[0] === 'discover' ? { servers: [] } : { renderers: [] };
    const wire = JSON.stringify(result) + '\n';
    queueMicrotask(() => { stdout(wire.slice(0, 5)); stdout(wire.slice(5)); });
    return new Promise(() => {}); // IINA serial queue is waiting for serve to exit.
  };
  assert.deepEqual(await executeHelper(exec, '/helper', ['discover'], 100), { status: 0, stdout: '{"servers":[]}' });
  assert.deepEqual(await executeHelper(exec, '/helper', ['renderers'], 100), { status: 0, stdout: '{"renderers":[]}' });
});
test('fallback exit failures, output errors and missing output remain errors', async () => {
  assert.equal((await executeHelper(async () => ({ status: 1, stdout: '{"error":"failed"}' }), '/helper', [])).status, 1);
  assert.match((await executeHelper((_p,_a,_c,out) => { out('{"error":"failed"}\n'); return new Promise(()=>{}); }, '/helper', [])).stdout, /failed/);
  await assert.rejects(executeHelper(() => new Promise(()=>{}), '/helper', [], 10), /timed out/);
});
