const test = require('node:test');
const assert = require('node:assert/strict');
const { createServiceBridge } = require('../plugin/service-bridge.js');

function setup() {
  const calls = [], commands = [];
  let emit, exit;
  const secret = 'private-test-session-token-for-loopback-tests';
  const api = {
    utils: { exec: (path, args, cwd, stdout) => {
      calls.push({ path, args }); emit = stdout;
      queueMicrotask(() => stdout(JSON.stringify({ event: 'ready', endpoint: 'http://127.0.0.1:8123', token: secret, status: { running: true, server: true, renderer: false, shares: [] } }) + '\n'));
      return new Promise(resolve => { exit = resolve; });
    } },
    http: { post: async (url, options) => {
      const request = JSON.parse(options.data.request);
      calls.push({ url, options, request });
      assert.equal(options.headers.Authorization, 'Bearer ' + secret);
      if (request.action === 'stop') exit({ status: 0, stdout: '', stderr: '' });
      return { statusCode: 200, text: JSON.stringify(request.action === 'status' ? { running: true, shares: [] } : { ok: true }) };
    } }
  };
  const bridge = createServiceBridge(api, { findHelper: () => '/plugin/bin/dlna-helper', onCommand: event => commands.push(event) });
  return { bridge, calls, commands, emit: value => emit(value), secret };
}

test('service is opt-in and its token never appears in public status or process arguments', async () => {
  const env = setup();
  assert.equal((await env.bridge.status()).running, false);
  assert.equal(env.calls.length, 0);
  const status = await env.bridge.start({ server: true, renderer: false, name: 'IINA DLNA' });
  assert.equal(status.running, true);
  assert.equal(JSON.stringify(status).includes(env.secret), false);
  assert.equal(JSON.stringify(env.calls[0].args).includes(env.secret), false);
  await env.bridge.stop();
});

test('fragmented NDJSON events produce a single receiver command', async () => {
  const env = setup(); await env.bridge.start({ renderer: true, server: false, name: 'IINA DLNA' });
  env.emit('{"event":"rendererCommand","id":"1","command":"pa');
  env.emit('use","arguments":{}}\n');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(env.commands.length, 1);
  assert.equal(env.commands[0].command, 'pause');
  await env.bridge.stop();
});

test('private administration is form-encoded through IINA HTTP and uses loopback only', async () => {
  const env = setup(); await env.bridge.start({ server: true, renderer: false, name: 'IINA DLNA' });
  await env.bridge.request({ action: 'unshare', id: 'share-id' });
  const request = env.calls.find(call => call.request && call.request.action === 'unshare');
  assert.equal(request.url, 'http://127.0.0.1:8123/session');
  assert.deepEqual(request.request, { action: 'unshare', id: 'share-id' });
  await env.bridge.stop();
});
