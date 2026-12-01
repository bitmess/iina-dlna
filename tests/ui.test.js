const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

// Minimal DOM adapter for event/state tests; browser layout remains a manual check.
class Element {
  constructor(tag = 'div') {
    this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {};
    this.value = ''; this.textContent = ''; this.disabled = false; this.hidden = false; this.parentNode = null;
  }
  get firstChild() { return this.children[0] || null; }
  set textContent(value) { this._text = String(value); this.children.forEach(child => { child.parentNode = null; }); this.children = []; }
  get textContent() { return (this._text || '') + this.children.map(child => child.textContent).join(''); }
  append(...children) { children.forEach(child => { child.parentNode = this; this.children.push(child); }); }
  appendChild(child) { this.append(child); return child; }
  insertBefore(child, before) { const index = before ? this.children.indexOf(before) : this.children.length; this.children.splice(index, 0, child); child.parentNode = this; return child; }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  replaceChildren(...children) { this.textContent = ''; this.append(...children); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key]; }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  async trigger(name, event = {}) { if (!this.disabled) await this.listeners[name]?.({ preventDefault() {}, ...event }); }
}
const settle = () => new Promise(resolve => setImmediate(resolve));

async function browser(options = {}) {
  const html = fs.readFileSync('plugin/ui/index.html', 'utf8');
  const nodes = new Map(), allNodes = [];
  const decode = value => value.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const tag of html.matchAll(/<([a-z][\w-]*)\b([^>]*)>/g)) {
    const node = new Element(tag[1]);
    node.hidden = /(?:^|\s)hidden(?:\s|$|=)/.test(tag[2]);
    for (const attr of tag[2].matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(attr[1], decode(attr[2]));
    if (node.getAttribute('id')) nodes.set(node.getAttribute('id'), node);
    allNodes.push(node);
  }
  const document = {
    documentElement: allNodes.find(node => node.tagName === 'html'),
    getElementById: id => nodes.get(id), createElement: tag => new Element(tag),
    createElementNS: (namespace, tag) => { const node = new Element(tag); node.namespaceURI = namespace; return node; },
    querySelectorAll: selector => allNodes.filter(node => node.getAttribute(selector.slice(1, -1)) !== undefined)
  };
  const calls = [];
  let service = { running: false, server: false, renderer: false, shares: [] };
  let listener;
  let browserShortcut = 'Shift+Meta+b';
  const bridge = {
    onMessage: (_, handler) => { listener = handler; },
    postMessage: (_, request) => {
      calls.push(request);
      if (options.failAction === request.action) {
        queueMicrotask(() => listener({ id: request.id, error: options.failureMessage || 'Unable to communicate with the DLNA service.' }));
        return;
      }
      if (request.action === 'browse' && request.payload.start === 100 && options.failNextPage) {
        options.failNextPage = false;
        queueMicrotask(() => listener({ id: request.id, error: '服务器暂时离线' }));
        return;
      }
      let result;
      if (request.action === 'set-shortcut' || request.action === 'reset-shortcut') { browserShortcut = request.action === 'reset-shortcut' ? 'Shift+Meta+b' : request.payload.shortcut; result = { browserShortcut }; }
      else if (request.action === 'settings' || request.action === 'set-language' || request.action === 'save-settings') result = { language: request.payload.language || 'auto', locale: request.payload.language === 'auto' ? options.locale || 'zh-Hans' : request.payload.language || options.locale || 'zh-Hans', deviceName: request.payload.deviceName || 'IINA DLNA', browserShortcut };
      else if (request.action === 'service-status') result = service;
      else if (request.action === 'service-start') result = service = { running: true, server: request.payload.server, renderer: request.payload.renderer, shares: [] };
      else if (request.action === 'service-stop') result = service = { running: false, server: false, renderer: false, shares: [] };
      else if (request.action === 'cast-local-file') { result = { id: 'local-1', title: 'Local film.mp4', size: 2048 }; if (!options.cancelPicker) service.shares.push(result); else result = null; }
      else if (request.action === 'unshare-local') { service.shares = service.shares.filter(item => item.id !== request.payload.id); result = service; }
      else if (request.action === 'renderers') result = { renderers: [{ name: 'Living room', location: 'http://tv/description.xml' }], warnings: [] };
      else if (request.action === 'renderer-describe') result = { name: 'Manual TV', location: request.payload.location };
      else if (['cast','cast-local','cast-folder','cast-local-file','cast-local-folder'].includes(request.action)) result = { ok: true, queue: { active:true,index:0,count:request.action.includes('folder') ? 2 : 1,currentTitle:'电影 0' } };
      else if (request.action === 'cast-queue') result = { active:true,index:0,count:2,currentTitle:'电影 0' };
      else if (request.action === 'renderer-control') result = { CurrentTransportState: 'PLAYING', RelTime: '00:00:12', TrackDuration: '01:00:00', CurrentVolume: '37', CurrentMute: '0' };
      else if (request.action === 'describe') result = { id: 'manual', name: 'Manual NAS', location: request.payload.location };
      else if (request.action === 'saved') result = [];
      else if (request.action === 'discover') result = { servers: options.servers || [{ name: '测试影院', id: 'uuid:1', location: 'http://nas:8200/rootDesc.xml' }], warnings: [] };
      else if (request.action === 'browse') {
        const start = request.payload.start;
        result = { start, numberReturned: 50, totalMatches: 150, folderToken:'folder-current', entries: [
          ...(options.withFolder ? [{id:request.payload.objectID === '0' ? 'child' : 'grandchild',title:'Child',isContainer:true,folderToken:'folder-child'}] : []),
          { id: 'film-' + start, title: '电影 ' + start, isContainer: false, playbackToken: 'token-' + start, mimeType: 'video/mp4' }
        ] };
      } else if (request.action === 'play') result = { playerID: 1, playlistCount: 2 };
      else if (request.action === 'forget') result = [];
      else throw new Error('Unexpected action: ' + request.action);
      const deliver = () => listener({ id: request.id, result });
      if (request.action === 'discover' && options.deferDiscovery) options.deferDiscovery(deliver);
      else if (request.action === 'browse' && options.deferBrowse) options.deferBrowse(request, deliver);
      else if (request.action === 'discover' && options.discoverReady) options.discoverReady.then(deliver);
      else if (request.action === 'saved' && options.savedReady) options.savedReady.then(deliver);
      else queueMicrotask(deliver);
    }
  };
  const window = { iina: bridge, navigator: { languages: options.languages || ['zh-CN'] } };
  const context = vm.createContext({ window, document, setTimeout, clearTimeout, setInterval, clearInterval, URL, console });
  vm.runInContext(fs.readFileSync('plugin/i18n.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('plugin/ui/client.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('plugin/ui/version.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('plugin/ui/icons.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('plugin/ui/swipe-back.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('plugin/ui/app.js', 'utf8'), context);
  await settle();
  return { nodes, calls, document, get: id => nodes.get(id) };
}

test('UI opens discovered server, plays listed movie, and filters the current page', async () => {
  const ui = await browser();
  assert.equal(ui.get('servers').children.length, 1);
  await ui.get('servers').children[0].trigger('click');
  await settle();
  assert.equal(ui.get('entries').children.length, 1);
  await ui.get('entries').children[0].children[0].trigger('click');
  await settle();
  assert.equal(ui.calls.find(call => call.action === 'play').payload.token, 'token-0');
  ui.get('filter').value = '不存在';
  await ui.get('filter').trigger('input');
  assert.equal(ui.get('empty-title').textContent, '当前页没有匹配内容');
});

test('previous page returns to the actual previous offset when server limits page size', async () => {
  const ui = await browser();
  await ui.get('servers').children[0].trigger('click');
  await settle();
  await ui.get('next').trigger('click');
  await settle();
  await ui.get('next').trigger('click');
  await settle();
  await ui.get('previous').trigger('click');
  await settle();
  const starts = ui.calls.filter(call => call.action === 'browse').map(call => call.payload.start);
  assert.deepEqual(starts, [0, 50, 100, 50]);
});

test('refresh retries a failed page at its requested offset and preserves previous navigation', async () => {
  const ui = await browser({ failNextPage: true });
  await ui.get('servers').children[0].trigger('click');
  await settle();
  await ui.get('next').trigger('click');
  await settle();
  await ui.get('next').trigger('click');
  await settle();
  assert.equal(ui.get('error').hidden, false);
  await ui.get('refresh').trigger('click');
  await settle();
  await ui.get('previous').trigger('click');
  await settle();
  assert.deepEqual(ui.calls.filter(call => call.action === 'browse').map(call => call.payload.start), [0, 50, 100, 100, 50]);
});

test('native locale overrides WebView locale and localizes static controls, accessibility and dynamic content', async () => {
  const ui = await browser({ locale: 'en', languages: ['zh-CN'] });
  assert.equal(ui.document.documentElement.lang, 'en');
  assert.equal(ui.document.title, 'Local Media · DLNA');
  assert.equal(ui.get('back').getAttribute('aria-label'), 'Go to parent folder');
  assert.equal(ui.get('filter').getAttribute('placeholder'), 'Filter this page');
  assert.equal(ui.get('next').textContent, 'Next Page');
  await ui.get('servers').children[0].trigger('click');
  await settle();
  assert.equal(ui.get('page-title').textContent, '测试影院');
  assert.match(ui.get('entries').children[0].children[0].title, /^Play in IINA: 电影/);
  ui.get('filter').value = 'unmatched';
  await ui.get('filter').trigger('input');
  assert.equal(ui.get('empty-title').textContent, 'No matches on this page');
});

test('Traditional Chinese localizes visible UI and ARIA labels', async () => {
  const ui = await browser({ locale: 'zh-Hant' });
  assert.equal(ui.document.documentElement.lang, 'zh-Hant');
  assert.equal(ui.get('filter').getAttribute('aria-label'), '篩選目前頁面');
  assert.equal(ui.get('next').textContent, '下一頁');
  assert.equal(ui.get('discover').textContent, '重新探索');
});

test('language changes immediately preserve the open folder, filter, and cast labels', async () => {
  const ui = await browser({ locale: 'en' });
  await ui.get('servers').children[0].trigger('click'); await settle();
  ui.get('filter').value = '电影'; await ui.get('filter').trigger('input');
  const browseCount = ui.calls.filter(call => call.action === 'browse').length;
  ui.get('language').value = 'zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.document.documentElement.lang, 'zh-Hant');
  assert.equal(ui.document.title, '區域網路媒體 · DLNA');
  assert.equal(ui.get('page-title').textContent, '测试影院');
  assert.equal(ui.get('filter').value, '电影');
  assert.equal(ui.calls.filter(call => call.action === 'browse').length, browseCount);
  assert.equal(ui.get('entries').children[0].children[1].textContent, '投放');
  assert.equal(ui.get('entries').children[0].children[1].getAttribute('aria-label'), '投放：电影 0');
  assert.match(ui.get('status').textContent, /點選影片/);
  assert.equal(ui.get('renderer').getAttribute('aria-label'), '遠端播放裝置');
  assert.equal(ui.get('service-status').textContent, '服務已停止。');
  ui.get('language').value = 'auto'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.document.documentElement.lang, 'en');
  assert.equal(ui.calls.filter(call => call.action === 'set-language').at(-1).payload.language, 'auto');
});

test('services require explicit roles and start; shares use native picker bridge and clear on stop', async () => {
  const ui = await browser({ locale: 'en' });
  assert.equal(ui.calls.some(call => call.action === 'service-start'), false);
  assert.equal(ui.get('service-start').disabled, true);
  assert.equal(ui.get('cast-local-file').disabled, true);
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  ui.get('enable-renderer').checked = true; await ui.get('enable-renderer').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls.find(call => call.action === 'service-start').payload)), { server: true, renderer: true });
  assert.equal(ui.get('enable-server').disabled, true);
  assert.equal(ui.get('cast-local-file').disabled, true);
  await ui.get('renderer-discover').trigger('click'); await settle();
  ui.get('renderer').value = 'http://tv/description.xml'; await ui.get('renderer').trigger('change');
  await ui.get('cast-local-file').trigger('click'); await settle();
  assert.equal(ui.get('shares').children[0].children[0].textContent, 'Local film.mp4');
  const remove = ui.get('shares').children[0].children[3];
  await remove.trigger('click'); await settle();
  assert.equal(ui.calls.find(call => call.action === 'unshare-local').payload.id, 'local-1');
  assert.equal(ui.get('shares').children[0].textContent, 'No local files shared.');
  await ui.get('cast-local-file').trigger('click'); await settle();
  await ui.get('service-stop').trigger('click'); await settle();
  assert.equal(ui.get('shares').children[0].textContent, 'No local files shared.');
  assert.equal(ui.get('cast-local-file').disabled, true);
  assert.equal(ui.get('service-status').textContent, 'Services are stopped.');
});

test('canceling the native file picker does not create a share', async () => {
  const ui = await browser({ cancelPicker: true, locale: 'en' });
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  await ui.get('renderer-discover').trigger('click'); await settle();
  ui.get('renderer').value = 'http://tv/description.xml'; await ui.get('renderer').trigger('change');
  await ui.get('cast-local-file').trigger('click'); await settle();
  assert.equal(ui.get('shares').children[0].textContent, 'No local files shared.');
  assert.equal(ui.get('service-error').hidden, true);
});

test('cast uses explicit remote buttons and preserves local playlist playback', async () => {
  const ui = await browser({ locale: 'en' });
  await ui.get('servers').children[0].trigger('click'); await settle();
  assert.equal(ui.get('entries').children[0].children[1].disabled, true);
  await ui.get('renderer-discover').trigger('click'); await settle();
  ui.get('renderer').value = 'http://tv/description.xml'; await ui.get('renderer').trigger('change');
  await ui.get('entries').children[0].children[1].trigger('click'); await settle();
  const cast = ui.calls.find(call => call.action === 'cast');
  assert.equal(cast.payload.renderer, 'http://tv/description.xml'); assert.equal(cast.payload.token, 'token-0');
  assert.equal(ui.calls.some(call => call.action === 'play'), false);
  await ui.get('entries').children[0].children[0].trigger('click'); await settle();
  assert.equal(ui.calls.find(call => call.action === 'play').payload.token, 'token-0');
  ui.get('renderer-address').value = 'http://manual/description.xml'; await ui.get('renderer-form').trigger('submit'); await settle();
  assert.equal(ui.get('renderer').value, 'http://manual/description.xml');
  await ui.get('remote-pause').trigger('click'); await settle();
  assert.equal(ui.calls.find(call => call.action === 'renderer-control').payload.action, 'pause');
});

test('remote seek, volume, mute, and status use the selected renderer and bounded input', async () => {
  const ui = await browser({ locale: 'en' });
  ui.get('renderer-address').value = 'http://manual/description.xml'; await ui.get('renderer-form').trigger('submit'); await settle();
  ui.get('remote-seconds').value = '65'; await ui.get('remote-seek').trigger('click'); await settle();
  ui.get('remote-volume').value = '75'; await ui.get('remote-volume-set').trigger('click'); await settle();
  ui.get('remote-muted').checked = true; await ui.get('remote-muted').trigger('change'); await settle();
  assert.deepEqual(ui.calls.filter(call => call.action === 'renderer-control').map(call => [call.payload.action, call.payload.seconds, call.payload.volume, call.payload.muted]), [ ['seek', 65, undefined, undefined], ['volume', undefined, 75, undefined], ['mute', undefined, undefined, true] ]);
  ui.get('remote-volume').value = '101'; await ui.get('remote-volume-set').trigger('click');
  assert.equal(ui.calls.filter(call => call.action === 'renderer-control').length, 3);
  assert.match(ui.get('cast-error').textContent, /valid number/);
  await ui.get('remote-status').trigger('click'); await settle();
  assert.equal(ui.get('remote-volume').value, '37'); assert.equal(ui.get('remote-muted').checked, false);
  assert.match(ui.get('cast-status').textContent, /Playing.*00:00:12.*01:00:00.*37.*Unmuted/);
  ui.get('language').value = 'zh-Hans'; await ui.get('language').trigger('change'); await settle();
  assert.match(ui.get('cast-status').textContent, /播放中.*音量 37.*未静音/);
});

test('shared local casting passes only a share id and selected renderer target', async () => {
  const ui = await browser({ locale: 'en' });
  await ui.get('renderer-discover').trigger('click'); await settle();
  ui.get('renderer').value = 'http://tv/description.xml'; await ui.get('renderer').trigger('change');
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  await ui.get('cast-local-file').trigger('click'); await settle();
  assert.equal(ui.calls.find(call => call.action === 'cast-local-file').payload.renderer, 'http://tv/description.xml');
  await ui.get('shares').children[0].children[2].trigger('click'); await settle();
  const cast = ui.calls.find(call => call.action === 'cast-local');
  assert.deepEqual(Object.keys(cast.payload).sort(), ['id', 'renderer']);
  assert.equal(cast.payload.id, 'local-1');
});


test('device name saves through settings without starting services', async () => {
  const ui = await browser({ locale: 'en' });
  ui.get('device-name').value = 'Living room IINA';
  await ui.get('save-settings').trigger('click'); await settle();
  assert.equal(ui.calls.find(call => call.action === 'save-settings').payload.deviceName, 'Living room IINA');
  assert.equal(ui.calls.some(call => call.action === 'service-start'), false);
});

test('service and remote failures stay visible and do not report success', async () => {
  const ui = await browser({ locale: 'en', failAction: 'service-start' });
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  assert.equal(ui.get('service-error').hidden, false);
  assert.equal(ui.get('service-status').textContent, 'Services are stopped.');
  assert.equal(ui.get('cast-local-file').disabled, true);
  ui.get('language').value = 'zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.get('service-error').textContent, '無法與 DLNA 服務通訊。');
  const remote = await browser({ locale: 'en', failAction: 'renderer-control', failureMessage: 'Remote playback command timed out.' });
  remote.get('renderer-address').value = 'http://tv/description.xml'; await remote.get('renderer-form').trigger('submit'); await settle();
  await remote.get('remote-play').trigger('click'); await settle();
  assert.equal(remote.get('cast-error').textContent, 'Remote playback command timed out.');
  assert.equal(remote.get('cast-status').textContent, 'Remote command failed.');
});

test('failed language preference change restores the actual language selection', async () => {
  const ui = await browser({ locale: 'en', failAction: 'set-language', failureMessage: 'Invalid language selection.' });
  ui.get('language').value = 'zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.document.documentElement.lang, 'en');
  assert.equal(ui.get('language').value, 'auto');
  assert.equal(ui.get('settings-error').textContent, 'Invalid language selection.');
});


test('switching language preserves and translates completed local playlist status', async () => {
  const ui = await browser({ locale: 'en' });
  await ui.get('servers').children[0].trigger('click'); await settle();
  await ui.get('entries').children[0].children[0].trigger('click'); await settle();
  assert.equal(ui.get('status').textContent, 'Opened in IINA: 电影 0 · 2 items in this folder');
  ui.get('language').value = 'zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.get('status').textContent, '已交給 IINA 開啟：电影 0 · 同目錄 2 項');
});

test('sidebar navigation shows one content page and preserves directory state', async () => {
  const ui = await browser({ locale: 'en' });
  assert.equal(ui.get('nav-dlna'), undefined, 'DLNA is entered through server rows only');
  assert.equal(ui.get('dlna-panel').hidden, false);
  assert.equal(ui.get('cast-panel').hidden, true);
  assert.equal(ui.get('settings-panel').hidden, true);
  await ui.get('servers').children[0].trigger('click'); await settle();
  ui.get('filter').value = '电影'; await ui.get('filter').trigger('input');
  const browseCount = ui.calls.filter(call => call.action === 'browse').length;
  await ui.get('nav-cast').trigger('click');
  assert.equal(ui.get('dlna-panel').hidden, true);
  assert.equal(ui.get('cast-panel').hidden, false);
  assert.equal(ui.get('nav-cast').getAttribute('aria-current'), 'page');
  assert.equal(ui.get('servers').children[0].getAttribute('aria-current'), 'false');
  await ui.get('nav-settings').trigger('click');
  assert.equal(ui.get('cast-panel').hidden, true);
  assert.equal(ui.get('settings-panel').hidden, false);
  ui.get('language').value = 'zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.get('settings-panel').hidden, false);
  assert.equal(ui.get('nav-settings').textContent, '設定');
  await ui.get('servers').children[0].trigger('click');
  assert.equal(ui.get('dlna-panel').hidden, false);
  assert.equal(ui.get('settings-panel').hidden, true);
  assert.equal(ui.get('filter').value, '电影');
  assert.equal(ui.get('page-title').textContent, '测试影院');
  assert.equal(ui.calls.filter(call => call.action === 'browse').length, browseCount);
});

test('selecting or discovering sidebar servers returns to DLNA content', async () => {
  const ui = await browser();
  assert.ok(ui.get('nav-settings'), 'settings navigation entry is present');
  await ui.get('nav-settings').trigger('click');
  await ui.get('servers').children[0].trigger('click'); await settle();
  assert.equal(ui.get('dlna-panel').hidden, false);
  assert.equal(ui.get('servers').children[0].getAttribute('aria-current'), 'true');
  await ui.get('nav-cast').trigger('click');
  await ui.get('discover').trigger('click'); await settle();
  assert.equal(ui.get('dlna-panel').hidden, false);
});

test('casting from the library opens remote controls with its result visible', async () => {
  const ui = await browser({ locale: 'en' });
  await ui.get('servers').children[0].trigger('click'); await settle();
  await ui.get('renderer-discover').trigger('click'); await settle();
  ui.get('renderer').value = 'http://tv/description.xml'; await ui.get('renderer').trigger('change');
  await ui.get('entries').children[0].children[1].trigger('click'); await settle();
  assert.ok(ui.get('dlna-panel'), 'library has its own page');
  assert.equal(ui.get('dlna-panel').hidden, true);
  assert.equal(ui.get('cast-panel').hidden, false);
  assert.match(ui.get('cast-status').textContent, /Sent.*Living room/);
});

test('startup discovery does not interrupt a page chosen while initialization waits', async () => {
  let ready;
  const savedReady = new Promise(resolve => { ready = resolve; });
  const ui = await browser({ savedReady });
  await ui.get('nav-settings').trigger('click');
  ready(); await settle();
  assert.equal(ui.get('settings-panel').hidden, false);
  assert.equal(ui.get('dlna-panel').hidden, true);
});

test('local services has a separate navigation page and retains running service state', async () => {
  const ui = await browser({ locale: 'en' });
  assert.ok(ui.get('nav-services'), 'local services has a navigation entry');
  await ui.get('nav-services').trigger('click');
  assert.equal(ui.get('services-panel').hidden, false);
  assert.equal(ui.get('settings-panel').hidden, true);
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  await ui.get('nav-settings').trigger('click');
  assert.equal(ui.get('settings-panel').hidden, false);
  assert.equal(ui.get('services-panel').hidden, true);
  ui.get('language').value = 'zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.get('nav-settings').textContent, '設定');
  assert.equal(ui.get('nav-services').textContent, '本機服務');
  assert.equal(ui.get('settings-panel').hidden, false);
  await ui.get('nav-services').trigger('click');
  assert.equal(ui.get('enable-server').disabled, true);
  assert.equal(ui.calls.filter(call => call.action === 'service-start').length, 1);
  assert.equal(ui.calls.some(call => call.action === 'service-stop'), false);
});

test('settings save errors appear on the settings page separately from service errors', async () => {
  const ui = await browser({ locale: 'en', failAction: 'save-settings', failureMessage: 'Invalid device name.' });
  await ui.get('nav-settings').trigger('click');
  await ui.get('save-settings').trigger('click'); await settle();
  assert.ok(ui.get('settings-error'), 'settings owns its error feedback');
  assert.equal(ui.get('settings-error').hidden, false);
  assert.equal(ui.get('settings-error').textContent, 'Invalid device name.');
  assert.equal(ui.get('service-error').hidden, true);
});

test('language and name fields belong to settings; sharing and receiver fields belong to services', () => {
  const html = fs.readFileSync('plugin/ui/index.html', 'utf8');
  const settings = html.match(/<section id="settings-panel"[\s\S]*?<\/section>/)[0];
  const services = html.match(/<section id="services-panel"[\s\S]*?<\/section>/);
  assert.ok(services, 'services has a dedicated content section');
  assert.equal(html.includes('id="share-local"'), false);
  assert.equal(services[0].includes('id="shares"'), false);
  assert.ok(html.match(/<section id="cast-panel"[\s\S]*?<\/section>/)[0].includes('id="shares"'));
  for (const id of ['language', 'device-name', 'save-settings']) assert.ok(settings.includes('id="' + id + '"'), id);
  for (const id of ['enable-server', 'enable-renderer', 'service-start', 'service-stop']) {
    assert.equal(settings.includes('id="' + id + '"'), false, id);
    assert.ok(services[0].includes('id="' + id + '"'), id);
  }
});

test('settings edits and restores the browser shortcut without changing services or navigation', async () => {
  const ui = await browser({ locale: 'en' });
  assert.ok(ui.get('shortcut-key'), 'settings contains shortcut editor');
  await ui.get('nav-settings').trigger('click');
  assert.equal(ui.get('shortcut-key').value, 'b');
  assert.equal(ui.get('shortcut-meta').checked, true);
  assert.equal(ui.get('shortcut-shift').checked, true);
  ui.get('shortcut-key').value = 'd';
  ui.get('shortcut-shift').checked = false;
  ui.get('shortcut-alt').checked = true;
  await ui.get('shortcut-key').trigger('change');
  assert.equal(ui.get('shortcut-preview').textContent, '⌥⌘D');
  await ui.get('shortcut-save').trigger('click'); await settle();
  assert.equal(ui.calls.find(call => call.action === 'set-shortcut').payload.shortcut, 'Alt+Meta+d');
  assert.equal(ui.get('settings-panel').hidden, false);
  assert.match(ui.get('shortcut-status').textContent, /saved/i);
  ui.get('language').value = 'zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.get('shortcut-key').value, 'd');
  await ui.get('shortcut-reset').trigger('click'); await settle();
  assert.equal(ui.get('shortcut-key').value, 'b');
  assert.equal(ui.get('shortcut-shift').checked, true);
  assert.equal(ui.get('shortcut-alt').checked, false);
  assert.equal(ui.calls.some(call => call.action === 'service-start'), false);
});

test('failed shortcut save leaves the editor available and reports a settings error', async () => {
  const ui = await browser({ locale: 'en', failAction: 'set-shortcut', failureMessage: 'Invalid shortcut. Use Command or Control with a letter, number, or F1–F12.' });
  assert.ok(ui.get('shortcut-save'), 'settings has a shortcut save action');
  await ui.get('shortcut-save').trigger('click'); await settle();
  assert.equal(ui.get('shortcut-save').disabled, false);
  assert.equal(ui.get('settings-error').hidden, false);
  assert.equal(ui.get('shortcut-status').textContent, '');
});

test('current network folder and local file/folder casting have distinct controls and queue navigation', async () => {
  const ui = await browser({ locale:'en' });
  await ui.get('servers').children[0].trigger('click'); await settle();
  await ui.get('renderer-discover').trigger('click'); await settle();
  ui.get('renderer').value='http://tv/description.xml'; await ui.get('renderer').trigger('change');
  assert.equal(ui.get('cast-local-file').disabled,true);
  await ui.get('cast-folder-current').trigger('click'); await settle();
  assert.equal(ui.calls.find(call=>call.action==='cast-folder').payload.token,'folder-current');
  assert.match(ui.get('queue-status').textContent,/1.*2/);
  assert.equal(ui.get('remote-next').disabled,false);
  await ui.get('remote-next').trigger('click'); await settle();
  assert.equal(ui.calls.find(call=>call.action==='renderer-control').payload.action,'next');
  ui.get('enable-server').checked=true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  assert.equal(ui.get('cast-local-file').disabled,false);
  await ui.get('cast-local-file').trigger('click'); await settle();
  await ui.get('cast-local-folder').trigger('click'); await settle();
  assert.equal(ui.calls.filter(call=>call.action==='cast-local-file').length,1);
  assert.equal(ui.calls.filter(call=>call.action==='cast-local-folder').length,1);
});

test('network folder rows have a casting button separate from directory browsing', async () => {
  const ui=await browser({locale:'en',withFolder:true});
  await ui.get('servers').children[0].trigger('click'); await settle();
  await ui.get('renderer-discover').trigger('click'); await settle();
  ui.get('renderer').value='http://tv/description.xml'; await ui.get('renderer').trigger('change');
  const folder=ui.get('entries').children[0];
  assert.equal(folder.children.length,2);
  await folder.children[1].trigger('click'); await settle();
  assert.equal(ui.calls.find(call=>call.action==='cast-folder').payload.token,'folder-child');
  await folder.children[0].trigger('click'); await settle();
  assert.equal(ui.calls.filter(call=>call.action==='browse').at(-1).payload.objectID,'child');
});

test('inline SVG icons survive discovery, dynamic rows, and language changes without CSS mask requests', async () => {
  const ui=await browser({locale:'en'});
  for(const id of ['back','refresh','nav-settings','discover']) assert.equal(ui.get(id).firstChild.tagName,'svg',id);
  assert.equal(ui.get('servers').children[0].children[0].firstChild.tagName,'svg');
  await ui.get('servers').children[0].trigger('click'); await settle();
  const row=ui.get('entries').children[0];
  assert.equal(row.children[0].children[0].children[0].firstChild.tagName,'svg');
  assert.equal(row.children[1].firstChild.tagName,'svg');
  ui.get('language').value='zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.get('nav-settings').textContent,'設定');
  assert.equal(ui.get('nav-settings').firstChild.tagName,'svg');
  await ui.get('discover').trigger('click'); await settle();
  assert.equal(ui.get('discover').firstChild.tagName,'svg');
  assert.equal(ui.get('discover').textContent,'重新探索');
});

test('help navigation below settings explains renderer URLs without changing browsing or starting services', async () => {
  const ui=await browser({locale:'en'});
  assert.ok(ui.get('nav-help'),'help entry exists below settings');
  const html=fs.readFileSync('plugin/ui/index.html','utf8');
  assert.ok(html.indexOf('id="nav-help"')>html.indexOf('id="nav-settings"'));
  await ui.get('servers').children[0].trigger('click'); await settle();
  ui.get('filter').value='电影'; await ui.get('filter').trigger('input');
  const requests=ui.calls.length;
  await ui.get('nav-help').trigger('click');
  assert.equal(ui.get('help-panel').hidden,false);
  assert.equal(ui.get('dlna-panel').hidden,true);
  assert.equal(ui.get('nav-help').getAttribute('aria-current'),'page');
  assert.match(ui.get('help-renderer-description').textContent,/XML/);
  assert.match(ui.get('help-renderer-source').textContent,/LOCATION/);
  assert.equal(ui.calls.length,requests);
  assert.equal(ui.calls.some(call=>call.action==='service-start'),false);
  ui.get('language').value='zh-Hant'; await ui.get('language').trigger('change'); await settle();
  assert.equal(ui.get('nav-help').textContent,'使用說明');
  assert.match(ui.get('help-renderer-description').textContent,/描述/);
  assert.equal(ui.get('help-panel').hidden,false);
  await ui.get('servers').children[0].trigger('click');
  assert.equal(ui.get('filter').value,'电影');
});

test('renderer address explanation opens the same help page from casting settings', async () => {
  const ui=await browser();
  assert.ok(ui.get('renderer-address-help'),'address field has contextual help');
  await ui.get('nav-cast').trigger('click');
  await ui.get('renderer-address-help').trigger('click');
  assert.equal(ui.get('help-panel').hidden,false);
  assert.equal(ui.get('cast-panel').hidden,true);
  assert.equal(ui.get('nav-help').firstChild.tagName,'svg');
});

test('brand subtitle displays the packaged plugin version and keeps it during language changes', async () => {
  const ui=await browser({locale:'en'});
  assert.ok(ui.get('brand-subtitle'),'brand has a version subtitle');
  const version=JSON.parse(fs.readFileSync('plugin/Info.json','utf8')).version;
  assert.equal(ui.get('brand-subtitle').textContent,'DLNA · IINA · v'+version);
  ui.get('language').value='zh-Hant';await ui.get('language').trigger('change');await settle();
  assert.equal(ui.get('brand-subtitle').textContent,'DLNA · IINA · v'+version);
});

test('right swipe returns one directory level and ignores momentum, root, controls, and inactive pages', async () => {
 const ui=await browser({withFolder:true});
 await ui.get('servers').children[0].trigger('click');await settle();
 const surface=ui.get('dlna-panel');
 const swipe=()=>surface.trigger('wheel',{deltaX:-24,deltaY:0,deltaMode:0,cancelable:true});
 const rootCount=ui.calls.filter(call=>call.action==='browse').length;
 for(let i=0;i<8;i++)await swipe();
 assert.equal(ui.calls.filter(call=>call.action==='browse').length,rootCount);
 await ui.get('entries').children[0].children[0].trigger('click');await settle();
 await ui.get('entries').children[0].children[0].trigger('click');await settle();
 const count=ui.calls.filter(call=>call.action==='browse').length;
 for(let i=0;i<6;i++)await surface.trigger('wheel',{deltaX:-24,deltaY:0,target:ui.get('filter')});
 assert.equal(ui.calls.filter(call=>call.action==='browse').length,count);
 for(let i=0;i<30;i++)await swipe();
 await settle();
 assert.equal(ui.calls.filter(call=>call.action==='browse').length,count+1);
 assert.equal(ui.calls.filter(call=>call.action==='browse').at(-1).payload.objectID,'child');
 await ui.get('nav-settings').trigger('click');
 for(let i=0;i<8;i++)await swipe();
 assert.equal(ui.calls.filter(call=>call.action==='browse').length,count+1);
});

test('directory loading leaves the list empty with a title spinner, then reveals data', async () => {
 let finish;
 const ui=await browser({deferBrowse:(_request,deliver)=>{finish=deliver;}});
 await ui.get('servers').children[0].trigger('click');
 try {
  assert.ok(ui.get('page-loading'),'title has a loading circle');
  assert.equal(ui.get('entries-skeleton'),undefined);
  assert.equal(ui.get('page-loading').hidden,false);
  assert.equal(ui.get('entries').children.length,0);
  assert.equal(ui.get('file-table').getAttribute('aria-busy'),'true');
  assert.equal(ui.get('entries').hidden,false);
  assert.equal(ui.get('empty').hidden,true);
  finish();await settle();
  assert.equal(ui.get('page-loading').hidden,true);
  assert.equal(ui.get('entries').hidden,false);
  assert.equal(ui.get('entries').getAttribute('data-reveal'),'true');
  assert.equal(ui.get('entries').children.length,1);
  assert.equal(ui.get('file-table').getAttribute('aria-busy'),'false');
 } finally { finish();await settle(); }
});

test('language changes do not hide the pending title spinner', async () => {
 const pending=[];
 const ui=await browser({deferBrowse:(_request,deliver)=>pending.push(deliver)});
 await ui.get('servers').children[0].trigger('click');
 try {
  assert.ok(ui.get('page-loading'),'title has a loading indicator');
  ui.get('language').value='zh-Hant';await ui.get('language').trigger('change');await settle();
  assert.equal(ui.get('page-loading').hidden,false);
  pending[0]();await settle();
  assert.equal(ui.get('page-loading').hidden,true);
 } finally { pending.forEach(deliver=>deliver());await settle(); }
});

test('first server discovery leaves an empty list and a title spinner until data arrives', async () => {
 let resolve;const discoverReady=new Promise(done=>{resolve=done;});
 const ui=await browser({discoverReady});
 try {
  assert.equal(ui.get('servers').getAttribute('aria-busy'),'true');
  assert.equal(ui.get('servers').children.length,0);
  assert.equal(ui.get('page-loading').hidden,false);
  resolve();await settle();
  assert.equal(ui.get('servers').getAttribute('aria-busy'),'false');
  assert.equal(ui.get('servers').children[0].tagName,'button');
 } finally { resolve();await settle(); }
});

test('outdated folder responses cannot clear the current title spinner', async () => {
 const pending=[];
 const ui=await browser({servers:[{name:'First',location:'http://first/description.xml'},{name:'Second',location:'http://second/description.xml'}],deferBrowse:(request,deliver)=>pending.push({request,deliver})});
 await ui.get('servers').children[0].trigger('click');
 await ui.get('servers').children[1].trigger('click');
 try {
  pending[0].deliver();await settle();
  assert.equal(ui.get('page-loading').hidden,false);
  assert.equal(ui.get('file-table').getAttribute('aria-busy'),'true');
  assert.equal(ui.get('page-title').textContent,'Second');
  pending[1].deliver();await settle();
  assert.equal(ui.get('page-loading').hidden,true);
  assert.equal(ui.get('entries').children.length,1);
 } finally { pending.forEach(item=>item.deliver());await settle(); }
});

test('a failed directory fetch removes the title spinner and exposes retry feedback', async () => {
 const ui=await browser({failAction:'browse'});
 await ui.get('servers').children[0].trigger('click');await settle();
 assert.equal(ui.get('page-loading').hidden,true);
 assert.equal(ui.get('file-table').getAttribute('aria-busy'),'false');
 assert.equal(ui.get('file-table').hidden,true);
 assert.equal(ui.get('error').hidden,false);
 assert.equal(ui.get('empty').hidden,false);
 assert.equal(ui.get('refresh').disabled,false);
});

test('successful rediscovery removes stopped servers instead of accumulating local service sessions', async () => {
  const options = { locale: 'en', servers: [{ id: 'nas', name: 'NAS', location: 'http://nas/root.xml' }, { id: 'session1', name: 'IINA DLNA', location: 'http://local:1234/description.xml' }] };
  const ui = await browser(options);
  assert.equal(ui.get('server-count').textContent, '2');
  options.servers = [options.servers[0]];
  await ui.get('discover').trigger('click'); await settle();
  assert.equal(ui.get('server-count').textContent, '1');
  assert.equal(ui.get('servers').children.length, 1);
  options.servers.push({ id: 'session2', name: 'IINA DLNA', location: 'http://local:5678/description.xml' });
  await ui.get('discover').trigger('click'); await settle();
  assert.equal(ui.get('server-count').textContent, '2');
});

test('empty scans remove the selected transient server and clear its directory', async () => {
  const options = { locale: 'en' };
  const ui = await browser(options);
  await ui.get('servers').children[0].trigger('click'); await settle();
  options.servers = [];
  await ui.get('discover').trigger('click'); await settle();
  assert.equal(ui.get('server-count').textContent, '0');
  assert.equal(ui.get('page-title').textContent, 'Select a server');
  assert.equal(ui.get('refresh').disabled, true);
});

test('manual server survives empty scans, while failed scans retain automatic results', async () => {
  const options = { locale: 'en' };
  const ui = await browser(options);
  options.failAction = 'discover';
  await ui.get('discover').trigger('click'); await settle();
  assert.equal(ui.get('server-count').textContent, '1');
  options.failAction = null;
  ui.get('manual-address').value = 'http://nas:8200/rootDesc.xml';
  await ui.get('manual-form').trigger('submit'); await settle();
  options.servers = [];
  await ui.get('discover').trigger('click'); await settle();
  assert.equal(ui.get('server-count').textContent, '1');
});

test('stopping services refreshes discovery once and keeps the services page visible', async () => {
  const options = { locale: 'en', servers: [{ id: 'nas', name: 'NAS', location: 'http://nas/root.xml' }, { id: 'local', name: 'IINA DLNA', location: 'http://local/description.xml' }] };
  const ui = await browser(options);
  await ui.get('nav-services').trigger('click');
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  const before = ui.calls.filter(call => call.action === 'discover').length;
  options.servers = [options.servers[0]];
  await ui.get('service-stop').trigger('click'); await settle();
  assert.equal(ui.calls.filter(call => call.action === 'discover').length, before + 1);
  assert.equal(ui.get('server-count').textContent, '1');
  assert.equal(ui.get('services-panel').hidden, false);
});

test('failed service stop does not trigger rediscovery', async () => {
  const options = { locale: 'en' };
  const ui = await browser(options);
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  const before = ui.calls.filter(call => call.action === 'discover').length;
  options.failAction = 'service-stop';
  await ui.get('service-stop').trigger('click'); await settle();
  assert.equal(ui.calls.filter(call => call.action === 'discover').length, before);
  assert.equal(ui.get('service-error').hidden, false);
});

test('stop waits for an older discovery before taking a fresh post-stop snapshot', async () => {
  const options = { locale: 'en', servers: [{ id: 'local', name: 'IINA DLNA', location: 'http://local/description.xml' }] };
  const ui = await browser(options);
  ui.get('enable-server').checked = true; await ui.get('enable-server').trigger('change');
  await ui.get('service-start').trigger('click'); await settle();
  const replies = [];
  options.deferDiscovery = deliver => replies.push(deliver);
  const scanning = ui.get('discover').trigger('click'); await settle();
  options.servers = [];
  const stopping = ui.get('service-stop').trigger('click'); await settle();
  assert.equal(replies.length, 1);
  replies[0](); await scanning; await settle();
  assert.equal(replies.length, 2);
  replies[1](); await stopping; await settle();
  assert.equal(ui.get('server-count').textContent, '0');
});
