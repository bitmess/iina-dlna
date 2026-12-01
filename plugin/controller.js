const { executeHelper } = require('./helper-output.js');
const IDENTIFIER = 'io.github.iina.dlna';
const { collectDirectoryPlaylist, collectFolderMedia, isHTTP } = require('./directory-playlist.js');
const { createTranslator, catalogs } = require('./i18n.js');
const { createSettings, DEFAULT_BROWSER_SHORTCUT } = require('./settings.js');
const { createServiceBridge } = require('./service-bridge.js');
const { createCastQueues } = require('./cast-queue.js');
const { createReceiverBridge } = require('./receiver-bridge.js');

function createController(api) {
  const view = api.standaloneWindow;
  const settings = createSettings(api);
  let { locale, t } = createTranslator([settings.snapshot().locale]);
  let helperPath;
  let activeProcesses = 0;
  let browseVersion = 0;
  let nextToken = 0;
  let playable = new Map();
  let nextPlayer = 0;
  const pendingPlayers = new Map();
  const renderers = new Map();
  const discoveryRequests = new Map();
  let stateBusy = false;
  let folders = new Map();
  const localCastShares = new Map();
  const castQueues = createCastQueues({
    cast: (renderer, item) => run(['renderer', renderer, 'cast', JSON.stringify(item)]),
    status: renderer => run(['renderer', renderer, 'status', '{}'])
  });
  function clearLocalQueues() { localCastShares.forEach((_, renderer) => castQueues.clear(renderer)); localCastShares.clear(); }

  const receiver = createReceiverBridge(api, { onState: state => {
    if (!service.isRunning() || stateBusy || !validState(state)) return;
    stateBusy = true;
    service.request({ action: 'state', state }).catch(() => {}).finally(() => { stateBusy = false; });
  } });
  const service = createServiceBridge(api, {
    findHelper,
    translate: (key, parameters, fallback) => t(Object.prototype.hasOwnProperty.call(catalogs.en, key) ? key : (fallback || key), parameters),
    onStopped: () => { receiver.release(); clearLocalQueues(); },
    onCommand: async event => {
      try {
        const state = await receiver.command(event);
        if (!validState(state)) throw new Error('Invalid renderer state.');
        await service.request({ action: 'command-result', id: event.id, ok: true, state });
      } catch (error) {
        if (service.isRunning()) await service.request({ action: 'command-result', id: event.id, ok: false, error: error.message || 'Invalid remote playback command.' }).catch(() => {});
      }
    }
  });

  function validState(state) {
    return state && ['NO_MEDIA_PRESENT', 'STOPPED', 'PLAYING', 'PAUSED_PLAYBACK', 'TRANSITIONING'].includes(state.transportState) &&
      (!state.url || isHTTP(state.url)) && ['position', 'duration', 'volume'].every(key => typeof state[key] === 'number' && Number.isFinite(state[key]) && state[key] >= 0) &&
      state.volume <= 100 && typeof state.muted === 'boolean';
  }
  function rendererLocation(payload) {
    if (!payload || typeof payload.renderer !== 'string' || !renderers.has(payload.renderer)) throw new Error('Select a playback device first.');
    return payload.renderer;
  }
  function updateLocale() {
    ({ locale, t } = createTranslator([settings.snapshot().locale]));
    view.setProperty({ title: t('Local Media'), resizable: true });
    if (api.menu.removeAllItems) api.menu.removeAllItems();
    addBrowserMenu();
    if (api.menu.forceUpdate) api.menu.forceUpdate();
    return settings.snapshot();
  }
  function addBrowserMenu() {
    api.menu.addItem(api.menu.item(t('Browse DLNA Servers…'), () => view.open(), { keyBinding: settings.snapshot().browserShortcut }));
  }

  api.global.onMessage('directory-playlist-result', result => {
    if (!result) return;
    const pending = pendingPlayers.get(result.label);
    if (!pending) return;
    pendingPlayers.delete(result.label);
    clearTimeout(pending.timer);
    if (result.ok === true) pending.resolve();
    else pending.reject(new Error(result.error || 'IINA could not create the folder playlist.'));
  });

  async function openPlaylist(queue) {
    const label = 'dlna-directory-' + Date.now() + '-' + (++nextPlayer);
    const url = queue.entries[queue.selectedIndex].url;
    const playerID = api.global.createPlayerInstance({ url, label, disableUI: false, enablePlugins: true });
    if (!Number.isSafeInteger(playerID) || playerID < 1) throw new Error('IINA could not create a player.');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingPlayers.delete(label);
        reject(new Error('Player playlist initialization timed out. Open the movie again.'));
      }, 60000);
      pendingPlayers.set(label, { resolve, reject, timer });
      try {
        // Label-addressed messages do not find managed players in IINA; use its ID.
        api.global.postMessage(playerID, 'directory-playlist', { label, entries: queue.entries, selectedIndex: queue.selectedIndex, expiresAt: Date.now() + 60000 });
      } catch (error) {
        clearTimeout(timer);
        pendingPlayers.delete(label);
        reject(error);
      }
    });
    return { playerID, playlistCount: queue.entries.length };
  }

  function findHelper() {
    if (helperPath && api.utils.fileInPath(helperPath)) return helperPath;
    // IINA exposes no plugin-root path API. Resolve packages by manifest identity,
    // including development symlinks and IINA's suffixed installation directories.
    const root = api.utils.resolvePath('~/Library/Application Support/com.colliderli.iina/plugins');
    const folders = api.file.list(root, { includeSubDir: false });
    for (const folder of folders) {
      if (!/\.iinaplugin(?:-dev)?$/.test(folder.filename)) continue;
      const base = root + '/' + folder.filename;
      try {
        const manifest = JSON.parse(api.file.read(base + '/Info.json'));
        const executable = base + '/bin/dlna-helper';
        if (manifest.identifier === IDENTIFIER && api.utils.fileInPath(executable)) {
          helperPath = executable;
          return helperPath;
        }
      } catch (_) { /* Ignore other plugins and incomplete packages. */ }
    }
    throw new Error('DLNA helper not found. Install the complete plugin package or build it first.');
  }

  async function run(args) {
    if (activeProcesses >= 4) throw new Error('Too many requests. Wait for the current operation and retry.');
    const path = findHelper();
    activeProcesses += 1;
    try {
      const output = await executeHelper((...parameters) => api.utils.exec(...parameters), path, args);
      let data;
      try { data = JSON.parse(output.stdout); }
      catch (_) { throw new Error('The helper returned invalid data. Check its execution permissions in the IINA log.'); }
      if (output.status !== 0 || data.error) throw new Error(t(data.errorCode || data.error || 'DLNA helper failed.', data.errorParams));
      if (Array.isArray(data.warningDetails)) {
        data.warnings = data.warningDetails.map(issue => (issue.host || t('Device')) + ': ' + t(issue.errorCode || issue.error, issue.errorParams));
      }
      if (Array.isArray(data.entries)) {
        data.entries.forEach(entry => { if (entry.titleIsFallback) entry.title = t('Untitled'); });
      }
      return data;
    } catch (error) {
      if (error instanceof Error) throw error;
      throw new Error('Unable to run the DLNA helper. Check permissions or reinstall the plugin.');
    } finally { activeProcesses -= 1; }
  }

  function discoverDevices(role) {
    if (discoveryRequests.has(role)) return discoveryRequests.get(role);
    const pending = run([role, '2']);
    discoveryRequests.set(role, pending);
    const clear = () => { if (discoveryRequests.get(role) === pending) discoveryRequests.delete(role); };
    pending.then(clear, clear);
    return pending;
  }

  function saved() {
    // Legacy `servers` mixed automatic discoveries with manual entries. Its
    // provenance is unrecoverable; never restore that cache as live devices.
    const legacy = api.preferences.get('servers');
    if (Array.isArray(legacy) && legacy.length) {
      api.preferences.set('servers', []); api.preferences.sync();
    }
    const value = api.preferences.get('manualServers');
    return Array.isArray(value) ? value.filter(isHTTP).slice(0, 20) : [];
  }

  function remember(locations) {
    const merged = locations.concat(saved()).filter(isHTTP);
    api.preferences.set('manualServers', Array.from(new Set(merged)).slice(0, 20));
    api.preferences.sync();
  }

  function text(value, errorKey, limit) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(errorKey);
    return value;
  }

  function respond(response) {
    // IINA versions interpolate JSON into a String.raw template literal.
    // Percent encoding keeps server text (including ` and ${...}) out of that source.
    view.postMessage('response', { id: response.id, encoded: encodeURIComponent(JSON.stringify(response)) });
  }

  async function action(name, payload) {
    switch (name) {
      case 'locale': return locale;
      case 'settings': return settings.snapshot();
      case 'set-shortcut': settings.setShortcut(payload.shortcut); return updateLocale();
      case 'reset-shortcut': settings.setShortcut(DEFAULT_BROWSER_SHORTCUT); return updateLocale();
      case 'set-language': settings.setLanguage(payload.language); return updateLocale();
      case 'save-settings': return settings.save(payload);
      case 'service-status': return service.status();
      case 'service-start': return service.start({ server: payload.server, renderer: payload.renderer, name: settings.snapshot().deviceName });
      case 'service-stop': return service.stop();
      case 'share-local': {
        const current = await service.status();
        if (!current.running || !current.server) throw new Error('DLNA service is not running.');
        const target = payload.target ? rendererLocation({ renderer: payload.target }) : undefined;
        const path = await api.utils.chooseFile(t('Choose a media file to share'), { chooseDir: false, allowedFileTypes: ['mp4', 'mkv', 'mov', 'm4v', 'avi', 'webm', 'mp3', 'flac', 'm4a', 'wav', 'ogg', 'jpg', 'jpeg', 'png'] });
        if (typeof path !== 'string' || !path) return null;
        return service.request({ action: 'share', path, target });
      }
      case 'unshare-local': {
        const id = text(payload.id, 'The selected shared file is no longer available.', 128);
        const result = await service.request({ action: 'unshare', id });
        localCastShares.forEach((ids, renderer) => { if (ids.has(id)) { castQueues.clear(renderer); localCastShares.delete(renderer); } });
        return result;
      }
      case 'cast-queue': return castQueues.snapshot(rendererLocation(payload));
      case 'cast-folder': {
        const target = rendererLocation(payload), source = folders.get(payload.token);
        if (!source) throw new Error('This folder is no longer available. Reload it and try again.');
        const page = await run(['browse', source.location, source.objectID, '0', '100']);
        const entries = await collectFolderMedia({ page }, start => run(['browse', source.location, source.objectID, String(start), '100']));
        localCastShares.delete(target);
        return { ok: true, queue: await castQueues.start(target, entries, source.title) };
      }
      case 'cast-local-file':
      case 'cast-local-folder': {
        const target = rendererLocation(payload);
        const current = await service.status();
        if (!current.running || !current.server) throw new Error('Start the local media server before casting local files.');
        const folder = name === 'cast-local-folder';
        const path = await api.utils.chooseFile(t(folder ? 'Choose a folder to cast' : 'Choose a media file to share'), folder ? { chooseDir: true } : { chooseDir: false, allowedFileTypes: ['mp4','m4v','mkv','mov','avi','webm','mp3','m4a','flac','wav','ogg'] });
        if (typeof path !== 'string' || !path) return null;
        const shared = await service.request({ action: folder ? 'share-folder' : 'share', path, target });
        const items = folder ? shared.items : [shared];
        localCastShares.set(target, new Set(items.map(item => item.id)));
        return { ok: true, queue: await castQueues.start(target, items, folder ? shared.title : shared.title) };
      }
      case 'renderers': {
        const result = await discoverDevices('renderers');
        result.renderers.forEach(item => { if (isHTTP(item.location)) renderers.set(item.location, item); });
        return result;
      }
      case 'renderer-describe': {
        const item = await run(['renderer-describe', text(payload.location, 'Invalid server address.', 4096)]);
        if (!isHTTP(item.location)) throw new Error('Invalid server address.');
        renderers.set(item.location, item);
        return item;
      }
      case 'cast': {
        const target = rendererLocation(payload);
        const source = playable.get(payload.token);
        if (!source || !isHTTP(source.entry.url)) throw new Error('This movie is no longer available. Reload the folder and try again.');
        localCastShares.delete(target);
        return { ok: true, queue: await castQueues.start(target, [source.entry], source.entry.title) };
      }
      case 'cast-local': {
        const target = rendererLocation(payload);
        const id = text(payload.id, 'The selected shared file is no longer available.', 128);
        const item = await service.request({ action: 'share-url', id, target });
        if (!item || !isHTTP(item.url)) throw new Error('The selected shared file is no longer available.');
        localCastShares.set(target, new Set([id]));
        return { ok: true, queue: await castQueues.start(target, [item], item.title) };
      }
      case 'renderer-control': {
        const target = rendererLocation(payload);
        if (!['play', 'pause', 'stop', 'seek', 'volume', 'mute', 'next', 'previous', 'status'].includes(payload.action)) throw new Error('Invalid remote playback command.');
        const queue = castQueues.snapshot(target);
        if (['next', 'previous'].includes(payload.action) && (queue.active || queue.autoAdvance === 'complete')) return { queue: await castQueues[payload.action](target) };
        const args = {};
        if (payload.action === 'seek') args.seconds = payload.seconds;
        if (payload.action === 'volume') args.volume = payload.volume;
        if (payload.action === 'mute') args.muted = payload.muted;
        castQueues.manual(target, payload.action);
        const result = await run(['renderer', target, payload.action, JSON.stringify(args)]);
        return Object.assign({}, result, { queue: castQueues.snapshot(target) });
      }
      case 'saved': return saved();
      case 'discover': {
        const result = await discoverDevices('discover');
        return result;
      }
      case 'describe': {
        const server = await run(['describe', text(payload.location, 'Invalid server address.', 4096)]);
        remember([server.location]);
        return server;
      }
      case 'forget': {
        api.preferences.set('manualServers', saved().filter(value => value !== payload.location));
        api.preferences.sync();
        return saved();
      }
      case 'browse': {
        const version = ++browseVersion;
        playable = new Map(); folders = new Map();
        const location = text(payload.location, 'Invalid server address.', 4096);
        const objectID = text(payload.objectID, 'Invalid folder ID.', 4096);
        const start = payload.start == null ? 0 : payload.start;
        if (!Number.isSafeInteger(start) || start < 0) throw new Error('Invalid folder pagination parameters.');
        const page = await run(['browse', location, objectID, String(start), '100']);
        if (version !== browseVersion) throw new Error('The folder request is outdated.');
        if (!Array.isArray(page.entries)) throw new Error('Invalid folder response.');
        page.folderToken = 'folder-' + (++nextToken);
        folders.set(page.folderToken, { location, objectID, title: t('Folder playlist') });
        page.entries.forEach(entry => {
          if (entry.isContainer) {
            entry.folderToken = 'folder-' + (++nextToken);
            folders.set(entry.folderToken, { location, objectID: entry.id, title: entry.title });
          }
          if (!entry.isContainer && isHTTP(entry.url)) {
            const token = 'media-' + (++nextToken);
            playable.set(token, { location, objectID, page, entry });
            entry.playbackToken = token;
          }
        });
        return page;
      }
      case 'play': {
        const source = playable.get(payload.token);
        if (!source || !isHTTP(source.entry.url)) throw new Error('This movie is no longer available. Reload the folder and try again.');
        // Keep this click's directory snapshot even if the browser navigates elsewhere.
        const queue = await collectDirectoryPlaylist(source, start =>
          run(['browse', source.location, source.objectID, String(start), '100']));
        return openPlaylist(queue);
      }
      default: throw new Error('Unsupported operation.');
    }
  }

  view.loadFile('ui/index.html');
  view.setProperty({ title: t('Local Media'), resizable: true });
  view.setFrame(960, 640);
  view.onMessage('request', async request => {
    if (!request || !Number.isSafeInteger(request.id) || typeof request.action !== 'string') return;
    try {
      const result = await action(request.action, request.payload || {});
      respond({ id: request.id, result });
    } catch (error) {
      const message = t(error && error.message ? error.message : String(error));
      api.console.log('DLNA: ' + message);
      respond({ id: request.id, error: message });
    }
  });
  addBrowserMenu();
}

module.exports = { createController };
