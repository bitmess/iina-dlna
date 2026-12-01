const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createController } = require('../plugin/controller.js');

function setup(exec, languages = ['zh-Hans']) {
  const messages = [], rawMessages = [], calls = [], players = [], items = [], values = {};
  const root = '/Users/test/Library/Application Support/com.colliderli.iina/plugins';
  let listener;
  const globalListeners = {}, queues = [];
  const api = {
    standaloneWindow: {
      loadFile: (file) => calls.push(['load', file]),
      setProperty: () => {}, setFrame: () => {}, open: () => calls.push(['open']),
      onMessage: (name, handler) => { listener = handler; },
      postMessage: (name, payload) => {
        rawMessages.push(payload);
        messages.push(payload.encoded ? JSON.parse(decodeURIComponent(payload.encoded)) : payload);
      }
    },
    menu: { item: (title, action, options) => ({ title, action, options }), addItem: (item) => items.push(item) },
    utils: {
      preferredLocalizations: () => languages,
      resolvePath: () => root,
      fileInPath: () => true,
      exec: async (file, args) => { calls.push([file, args]); return exec ? exec(args) : { status: 0, stdout: '{}' }; }
    },
    file: {
      list: () => [{ filename: 'dlna.iinaplugin-dev', isDir: true }],
      read: () => JSON.stringify({ identifier: 'io.github.iina.dlna' })
    },
    preferences: { get: key => values[key], set: (key, value) => { values[key] = value; }, sync: () => calls.push(['sync']) },
    global: {
      createPlayerInstance: (options) => { players.push(options); return 7; },
      onMessage: (name, handler) => { globalListeners[name] = handler; },
      postMessage: (target, name, data) => {
        queues.push({ target, name, data });
        queueMicrotask(() => globalListeners['directory-playlist-result']({ label: data.label, ok: true }));
      }
    },
    console: { log: () => {}, error: () => {} }
  };
  createController(api);
  return { api, calls, players, items, values, messages, rawMessages, queues, globalListeners, send: async (action, payload = {}, id = 1) => {
    await listener({ id, action, payload });
    return messages.findLast(message => message.id === id);
  } };
}

const page = { entries: [{ id: 'a', title: '电影', isContainer: false, url: 'http://nas:8200/movie.mkv?a=1&b=2' }], start: 0, numberReturned: 1, totalMatches: 1 };

test('menu opens a browser without a player; ready requests receive saved locations', async () => {
  const env = setup();
  assert.deepEqual(env.calls[0], ['load', 'ui/index.html']);
  assert.equal(env.items[0].options.keyBinding, 'Shift+Meta+b');
  env.items[0].action();
  assert.deepEqual(env.calls.at(-1), ['open']);
  assert.deepEqual((await env.send('saved')).result, []);
});

test('play gathers the entire directory across pages and initializes the native player at clicked index', async () => {
  const movie = id => ({ id, title: id, url: 'http://nas/' + id + '.mp4', isContainer: false });
  const rows = [{ id: 'folder', isContainer: true }, movie('a'), movie('b'), { id: 'cover', url: null }, movie('c')];
  const env = setup(args => {
    const start = Number(args[3]);
    const entries = rows.slice(start, start + 2);
    return { status: 0, stdout: JSON.stringify({ start, entries, numberReturned: entries.length, totalMatches: 5 }) };
  });
  const listing = await env.send('browse', { location: 'http://nas', objectID: 'movies', start: 2 });
  const result = await env.send('play', { token: listing.result.entries[0].playbackToken });
  assert.equal(result.result.playerID, 7);
  assert.deepEqual(env.queues[0].data.entries.map(entry => entry.id), ['a', 'b', 'c']);
  assert.equal(env.queues[0].target, 7);
  assert.equal(env.queues[0].data.selectedIndex, 1);
  assert.equal(env.players[0].url, 'http://nas/b.mp4');
  assert.match(env.players[0].label, /^dlna-directory-/);
  assert.deepEqual(env.calls.filter(call => Array.isArray(call[1]) && call[1][0] === 'browse').map(call => call[1][3]), ['2', '0', '4']);
});

test('queue preparation failure does not open a player with an incomplete directory', async () => {
  const env = setup(args => args[3] === '0'
    ? { status: 0, stdout: JSON.stringify({ ...page, totalMatches: 2 }) }
    : { status: 1, stdout: '{"error":"server offline"}' });
  const listing = await env.send('browse', { location: 'http://nas', objectID: '0', start: 0 });
  const result = await env.send('play', { token: listing.result.entries[0].playbackToken });
  assert.equal(result.error, 'server offline');
  assert.equal(env.players.length, 0);
});

test('native queue errors are returned instead of reporting playback success', async () => {
  const env = setup(() => ({ status: 0, stdout: JSON.stringify(page) }));
  env.api.global.postMessage = (_, name, data) => {
    assert.equal(name, 'directory-playlist');
    env.globalListeners['directory-playlist-result']({ label: data.label, ok: false, error: 'native queue failed' });
  };
  const listing = await env.send('browse', { location: 'http://nas', objectID: '0', start: 0 });
  const result = await env.send('play', { token: listing.result.entries[0].playbackToken });
  assert.equal(result.error, 'native queue failed');
});

test('server text survives IINA template-literal transport without executing expressions', async () => {
  const title = '电影 `${globalThis.injected = 1}` \\ test';
  const env = setup(() => ({ status: 0, stdout: JSON.stringify({ ...page, entries: [{ ...page.entries[0], title }] }) }));
  await env.send('browse', { location: 'http://nas', objectID: '0', start: 0 });
  const raw = env.rawMessages.at(-1);
  let delivered;
  const context = { window: { iina: { _emit: (_, json) => { delivered = JSON.parse(json); } } } };
  // IINA's native message hub interpolates serialized objects in String.raw literals.
  vm.runInNewContext('window.iina._emit(`response`, String.raw`' + JSON.stringify(raw) + '`)', context);
  const decoded = delivered.encoded ? JSON.parse(decodeURIComponent(delivered.encoded)) : delivered;
  assert.equal(context.injected, undefined);
  assert.equal(decoded.result.entries[0].title, title);
});

test('browse passes hostile-looking object IDs as a single argument and uses native helper', async () => {
  const env = setup(() => ({ status: 0, stdout: JSON.stringify(page) }));
  const response = await env.send('browse', { location: 'http://nas:8200/rootDesc.xml', objectID: 'a;$(touch /tmp/no)', start: 100 });
  assert.ok(response.result.entries[0].playbackToken);
  const invocation = env.calls.find(call => call[0].endsWith('/bin/dlna-helper'));
  assert.deepEqual(invocation[1], ['browse', 'http://nas:8200/rootDesc.xml', 'a;$(touch /tmp/no)', '100', '100']);
});

test('only a currently listed media token opens an IINA player', async () => {
  const env = setup(() => ({ status: 0, stdout: JSON.stringify(page) }));
  assert.match((await env.send('play', { url: 'file:///etc/passwd' })).error, /重新|失效|影片/);
  assert.equal(env.players.length, 0);
  const response = await env.send('browse', { location: 'http://nas/rootDesc.xml', objectID: '0', start: 0 });
  const token = response.result.entries[0].playbackToken;
  assert.equal((await env.send('play', { token })).result.playerID, 7);
  assert.equal(env.players[0].url, 'http://nas:8200/movie.mkv?a=1&b=2');
  assert.equal(env.players[0].disableUI, false);
});

test('helper failures and missing executables become correlated UI errors', async () => {
  const env = setup(() => ({ status: 1, stdout: '{"error":"No Such Object"}' }));
  assert.equal((await env.send('browse', { location: 'http://nas', objectID: 'bad', start: 0 }, 19)).error, 'No Such Object');
  env.api.utils.fileInPath = () => false;
  assert.match((await env.send('discover', {}, 20)).error, /辅助程序|插件包/);
});

test('successful descriptions persist normalized locations; failed descriptions do not', async () => {
  const env = setup(() => ({ status: 0, stdout: '{"id":"uuid:a","name":"NAS","location":"http://nas:8200/rootDesc.xml"}' }));
  await env.send('describe', { location: 'nas:8200' });
  assert.deepEqual(env.values.manualServers, ['http://nas:8200/rootDesc.xml']);
  assert.ok(env.calls.some(call => call[0] === 'sync'));
  const failed = setup(() => ({ status: 1, stdout: '{"error":"unreachable"}' }));
  await failed.send('describe', { location: 'bad:8200' });
  assert.equal(failed.values.servers, undefined);
});

test('unsafe helper media URLs are never authorized for playback', async () => {
  const bad = { ...page, entries: [{ ...page.entries[0], url: 'javascript:alert(1)' }] };
  const env = setup(() => ({ status: 0, stdout: JSON.stringify(bad) }));
  const response = await env.send('browse', { location: 'http://nas', objectID: '0', start: 0 });
  assert.equal(response.result.entries[0].playbackToken, undefined);
  assert.equal(env.players.length, 0);
});

test('a stale browse response cannot replace the current page playback authorization', async () => {
  let finishOld;
  const env = setup(args => args[2] === 'old'
    ? new Promise(resolve => { finishOld = () => resolve({ status: 0, stdout: JSON.stringify(page) }); })
    : { status: 0, stdout: JSON.stringify(page) });
  const old = env.send('browse', { location: 'http://nas', objectID: 'old', start: 0 }, 1);
  const current = await env.send('browse', { location: 'http://nas', objectID: 'new', start: 0 }, 2);
  finishOld();
  assert.match((await old).error, /过期/);
  assert.equal((await env.send('play', { token: current.result.entries[0].playbackToken }, 3)).result.playerID, 7);
});

test('browsing elsewhere while a queue is collected does not replace the clicked directory snapshot', async () => {
  let finishOldPage;
  const old = [0, 1].map(id => ({ id: String(id), url: 'http://old/' + id + '.mp4', title: String(id), isContainer: false }));
  const env = setup(args => {
    if (args[2] === 'new') return { status: 0, stdout: JSON.stringify(page) };
    const start = Number(args[3]);
    const result = { status: 0, stdout: JSON.stringify({ start, entries: [old[start]], numberReturned: 1, totalMatches: 2 }) };
    return start === 0 ? new Promise(resolve => { finishOldPage = () => resolve(result); }) : result;
  });
  const listing = await env.send('browse', { location: 'http://old', objectID: 'old', start: 1 }, 1);
  const playing = env.send('play', { token: listing.result.entries[0].playbackToken }, 2);
  await env.send('browse', { location: 'http://new', objectID: 'new', start: 0 }, 3);
  finishOldPage();
  assert.equal((await playing).result.playlistCount, 2);
  assert.deepEqual(env.queues[0].data.entries.map(entry => entry.url), ['http://old/0.mp4', 'http://old/1.mp4']);
  assert.equal(env.players[0].url, 'http://old/1.mp4');
});

test('controller localizes its native menu and structured helper errors using app language', async () => {
  for (const [languages, menu, error] of [
    [['en-US'], 'Browse DLNA Servers…', 'Failed to read device description: HTTP 404.'],
    [['zh-Hant'], '瀏覽 DLNA 伺服器…', '讀取裝置描述失敗：HTTP 404。'],
    [['zh-CN'], '浏览 DLNA 服务器…', '读取设备描述失败：HTTP 404。']
  ]) {
    const env = setup(() => ({ status: 1, stdout: JSON.stringify({ error: 'Failed to read device description: HTTP 404.', errorCode: 'Failed to read device description: HTTP {status}.', errorParams: { status: '404' } }) }), languages);
    assert.equal(env.items[0].title, menu);
    assert.equal((await env.send('describe', { location: 'http://nas' })).error, error);
  }
});

test('only explicit native fallback titles are translated; user and server titles are unchanged', async () => {
  const entries = [{ ...page.entries[0], title: 'Untitled', titleIsFallback: false }, { ...page.entries[0], id: 'b', title: 'Untitled', titleIsFallback: true }];
  const env = setup(() => ({ status: 0, stdout: JSON.stringify({ ...page, entries, numberReturned: 2, totalMatches: 2 }) }));
  const result = await env.send('browse', { location: 'http://nas', objectID: '0', start: 0 });
  assert.deepEqual(result.result.entries.map(entry => entry.title), ['Untitled', '未命名']);
});

test('discovery warnings translate helper issues while preserving host and server detail', async () => {
  const env = setup(() => ({ status: 0, stdout: JSON.stringify({ servers: [], warnings: ['original'], warningDetails: [{ host: 'nas.local', error: 'Network request failed: Connection refused', errorCode: 'Network request failed: {detail}', errorParams: { detail: 'Connection refused' } }] }) }), ['zh-Hant']);
  const result = await env.send('discover');
  assert.deepEqual(result.result.warnings, ['nas.local: 網路請求失敗：Connection refused']);
});

test('language and device name settings persist and update native menu without restarting IINA', async () => {
  const env = setup();
  const initial = (await env.send('settings')).result;
  assert.equal(initial.language, 'auto');
  assert.equal(initial.locale, 'zh-Hans');
  assert.equal(initial.deviceName, 'IINA DLNA');
  const changed = await env.send('set-language', { language: 'en' });
  assert.equal(changed.result.locale, 'en');
  assert.equal(env.values.language, 'en');
  assert.equal(env.items.at(-1).title, 'Browse DLNA Servers…');
  assert.equal(env.items.at(-1).options.keyBinding, 'Shift+Meta+b');
  assert.equal((await env.send('save-settings', { deviceName: 'Living Room' })).result.deviceName, 'Living Room');
  assert.equal(env.values.deviceName, 'Living Room');
  assert.ok((await env.send('set-language', { language: 'javascript:alert(1)' })).error);
  assert.equal(env.values.language, 'en');
});

test('local network service is disabled until explicitly started', async () => {
  const env = setup();
  assert.equal((await env.send('service-status')).result.running, false);
  const result = await env.send('share-local', { path: '/private/not-authorized.mp4' });
  assert.ok(result.error);
  assert.equal(env.calls.some(call => Array.isArray(call[1]) && call[1][0] === 'serve'), false);
});

test('renderer controls accept only selected devices and validated actions', async () => {
  const location = 'http://television:1234/description.xml';
  const env = setup(args => args[0] === 'renderers'
    ? { status: 0, stdout: JSON.stringify({ renderers: [{ id: 'uuid:tv', name: 'TV', location }], warnings: [] }) }
    : { status: 0, stdout: '{"CurrentTransportState":"STOPPED"}' });
  assert.ok((await env.send('renderer-control', { renderer: location, action: 'status' })).error);
  await env.send('renderers');
  assert.equal((await env.send('renderer-control', { renderer: location, action: 'status' })).result.CurrentTransportState, 'STOPPED');
  assert.ok((await env.send('renderer-control', { renderer: location, action: 'exec', path: '/private/secret' })).error);
  assert.ok((await env.send('cast', { renderer: location, url: 'file:///private/secret' })).error);
});

test('sharing awaits the native file picker and ignores a WebView-supplied path', async () => {
  const env = setup();
  let finish;
  const requests = [];
  env.api.utils.exec = (path, args, cwd, output) => {
    queueMicrotask(() => output(JSON.stringify({ event: 'ready', endpoint: 'http://127.0.0.1:8123', token: 'private-test-session-token-for-loopback-tests', status: { running: true, server: true, renderer: false, shares: [] } }) + '\n'));
    return new Promise(resolve => { finish = resolve; });
  };
  env.api.http = { post: async (_, options) => {
    const request = JSON.parse(options.data.request); requests.push(request);
    if (request.action === 'stop') finish({ status: 0, stdout: '', stderr: '' });
    return { statusCode: 200, data: request.action === 'status' ? { running: true, server: true, renderer: false, shares: [] } : (request.action === 'share' ? { id: 'selected', title: 'Movie', url: 'http://192.0.2.1/movie.mp4' } : { ok: true }) };
  } };
  env.api.utils.chooseFile = async () => '/shared/selected-by-user.mp4';
  await env.send('service-start', { server: true, renderer: false });
  try {
    const result = await env.send('share-local', { path: '/shared/not-authorized.mp4' });
    assert.equal(result.result.id, 'selected');
    assert.equal(requests.find(request => request.action === 'share').path, '/shared/selected-by-user.mp4');
  } finally { await env.send('service-stop'); }
});

test('simultaneous discovery roles run independently and repeated requests share their in-flight work', async () => {
  const releases = {};
  const env = setup(args => new Promise(resolve => { releases[args[0]] = resolve; }));
  const server = env.send('discover', {}, 501);
  const renderer = env.send('renderers', {}, 502);
  const repeat = env.send('discover', {}, 503);
  assert.equal(env.calls.filter(call => Array.isArray(call[1]) && call[1][0] === 'discover').length, 1);
  assert.equal(env.calls.filter(call => Array.isArray(call[1]) && call[1][0] === 'renderers').length, 1);
  releases.renderers({ status: 0, stdout: JSON.stringify({ renderers: [], warnings: [] }) });
  assert.deepEqual((await renderer).result.renderers, []);
  releases.discover({ status: 0, stdout: JSON.stringify({ servers: [], warnings: [] }) });
  assert.deepEqual((await server).result.servers, []);
  assert.deepEqual((await repeat).result.servers, []);
  const retry = env.send('discover', {}, 504);
  releases.discover({ status: 0, stdout: JSON.stringify({ servers: [], warnings: [] }) });
  await retry;
  assert.equal(env.calls.filter(call => Array.isArray(call[1]) && call[1][0] === 'discover').length, 2);
});

test('browser shortcut persists, refreshes a single native menu, and survives language changes', async () => {
  const env = setup();
  assert.equal((await env.send('settings')).result.browserShortcut, 'Shift+Meta+b');
  env.api.menu.removeAllItems = () => env.items.splice(0);
  env.api.menu.forceUpdate = () => env.calls.push(['menu-update']);
  const changed = await env.send('set-shortcut', { shortcut: 'Meta+Alt+D' });
  assert.equal(changed.result.browserShortcut, 'Alt+Meta+d');
  assert.equal(env.values.browserShortcut, 'Alt+Meta+d');
  assert.equal(env.items.length, 1);
  assert.equal(env.items[0].options.keyBinding, 'Alt+Meta+d');
  await env.send('set-language', { language: 'en' });
  assert.equal(env.items[0].options.keyBinding, 'Alt+Meta+d');
  await env.send('reset-shortcut');
  assert.equal(env.items[0].options.keyBinding, 'Shift+Meta+b');
  assert.equal(env.items.length, 1);
});

test('invalid shortcut edits leave the saved preference and native menu unchanged', async () => {
  const env = setup();
  for (const shortcut of ['', 'b', 'Shift+b', 'Meta+Meta+b', 'Meta+ENTER', 'Meta+F99', 'Meta+b\\n', 'Meta+javascript:alert(1)']) {
    const reply = await env.send('set-shortcut', { shortcut });
    assert.ok(reply.error, shortcut);
    assert.equal(env.values.browserShortcut, undefined);
    assert.equal(env.items[0].options.keyBinding, 'Shift+Meta+b');
  }
});

test('only listed folder tokens can cast complete folders and queue navigation sends adjacent items', async () => {
  const location = 'http://tv/description.xml';
  const env = setup(args => {
    if (args[0] === 'renderer-describe') return { status: 0, stdout: JSON.stringify({ name: 'TV', location }) };
    if (args[0] === 'browse') return { status: 0, stdout: JSON.stringify(args[2] === 'folder' ? { start: 0, numberReturned: 2, totalMatches: 2, entries: [ { id:'a',title:'A',url:'http://nas/a.mp4',mimeType:'video/mp4' }, { id:'b',title:'B',url:'http://nas/b.mp4',mimeType:'video/mp4' } ] } : { start:0,numberReturned:1,totalMatches:1,entries:[{id:'folder',title:'Movies',isContainer:true}] }) };
    return { status: 0, stdout: '{}' };
  });
  await env.send('renderer-describe', { location });
  const listing = await env.send('browse', { location:'http://nas/rootDesc.xml',objectID:'0' });
  const token = listing.result.entries[0].folderToken;
  assert.ok(token, 'listed folders receive casting authority');
  assert.ok((await env.send('cast-folder',{renderer:location,token:'forged'})).error);
  const cast = await env.send('cast-folder', { renderer:location,token });
  assert.equal(cast.result.queue.count, 2);
  assert.equal(cast.result.queue.currentTitle, 'A');
  await env.send('renderer-control', { renderer:location,action:'next' });
  const calls = env.calls.filter(call => Array.isArray(call[1]) && call[1][0] === 'renderer' && call[1][2] === 'cast');
  assert.deepEqual(calls.map(call => JSON.parse(call[1][3]).title), ['A','B']);
  await env.send('renderer-control', { renderer:location,action:'stop' });
});

test('local file and folder casting use only native selections and clear queues when services stop', async () => {
  const env=setup(), target='http://tv/description.xml', requests=[], casts=[], picks=[];
  let finish;
  const items=[{id:'a',title:'A',url:'http://192.0.2.1/a.mp4',mimeType:'video/mp4'},{id:'b',title:'B',url:'http://192.0.2.1/b.mp4',mimeType:'video/mp4'}];
  env.api.utils.exec=(_path,args,_cwd,output)=>{
    if(args[0]==='serve'){
      queueMicrotask(()=>output(JSON.stringify({event:'ready',endpoint:'http://127.0.0.1:8123',token:'private-test-session-token-for-loopback-tests',status:{running:true,server:true,renderer:false,shares:[]}})+'\n'));
      return new Promise(resolve=>{finish=resolve;});
    }
    if(args[0]==='renderer')casts.push(JSON.parse(args[3]));
    return Promise.resolve({status:0,stdout:JSON.stringify(args[0]==='renderer-describe'?{name:'TV',location:target}:{})});
  };
  env.api.http={post:async(_url,options)=>{
    const request=JSON.parse(options.data.request);requests.push(request);
    if(request.action==='stop')finish({status:0,stdout:'',stderr:''});
    return {statusCode:200,data:request.action==='status'?{running:true,server:true,shares:items}:request.action==='share-folder'?{title:'Chosen folder',items}:request.action==='share'?items[0]:{ok:true}};
  }};
  env.api.utils.chooseFile=async(_title,options)=>{picks.push(options);return options.chooseDir?'/shared/chosen-folder':'/shared/chosen-file.mp4';};
  await env.send('renderer-describe',{location:target});
  await env.send('service-start',{server:true,renderer:false});
  try{
    assert.equal((await env.send('cast-local-file',{renderer:target,path:'/shared/forged'})).result.queue.count,1);
    assert.equal((await env.send('cast-local-folder',{renderer:target,path:'/shared/forged'})).result.queue.count,2);
    assert.equal(requests.find(request=>request.action==='share').path,'/shared/chosen-file.mp4');
    assert.equal(requests.find(request=>request.action==='share-folder').path,'/shared/chosen-folder');
    assert.deepEqual(picks.map(pick=>pick.chooseDir),[false,true]);
    assert.equal(casts[0].url,items[0].url);
    env.api.utils.chooseFile=async()=>null;
    assert.equal((await env.send('cast-local-folder',{renderer:target})).result,null);
    assert.equal(requests.filter(request=>request.action==='share-folder').length,1);
  }finally{await env.send('service-stop');}
  assert.equal((await env.send('cast-queue',{renderer:target})).result.active,false);
});

test('discovery consumes stdout even when native exec completion is blocked by a running service', async () => {
  const env = setup();
  env.api.utils.exec = (_path, args, _cwd, stdout) => {
    queueMicrotask(() => stdout(JSON.stringify(args[0] === 'discover' ? { servers: [], warnings: [] } : { renderers: [], warnings: [] }) + '\n'));
    return new Promise(() => {});
  };
  const results = await Promise.all([env.send('discover', {}, 901), env.send('renderers', {}, 902)]);
  assert.deepEqual(results[0].result.servers, []);
  assert.deepEqual(results[1].result.renderers, []);
});

test('automatic discovery is transient and legacy mixed server cache is discarded', async () => {
  const env = setup(() => ({ status: 0, stdout: JSON.stringify({ servers: [{ id: 'local', location: 'http://local:1234/description.xml' }], warnings: [] }) }));
  env.values.servers = ['http://old-local:9999/description.xml'];
  assert.deepEqual((await env.send('saved')).result, []);
  await env.send('discover');
  assert.deepEqual((await env.send('saved')).result, []);
  assert.deepEqual(env.values.servers, []);
});

test('manual-only bookmarks survive a controller restart and forget removes them', async () => {
  const env = setup();
  env.values.servers = ['http://legacy-local/description.xml'];
  env.values.manualServers = ['http://nas:8200/rootDesc.xml'];
  assert.deepEqual((await env.send('saved')).result, ['http://nas:8200/rootDesc.xml']);
  assert.deepEqual(env.values.servers, []);
  assert.deepEqual((await env.send('forget', { location: 'http://nas:8200/rootDesc.xml' })).result, []);
});
