(function () {
  'use strict';
  let translator = window.DLNAI18n.createTranslator(window.navigator ? window.navigator.languages : ['en']);
  const localizedMessages = new Map();
  const t = (key, parameters) => {
    const message = translator.t(key, parameters);
    localizedMessages.set(message, [key, parameters]);
    if (localizedMessages.size > 2048) localizedMessages.delete(localizedMessages.keys().next().value);
    return message;
  };
  window.DLNAI18n.translateDocument(document, translator);
  window.DLNAIcons.decorate(document);
  const $ = id => document.getElementById(id);
  $('brand-subtitle').textContent = 'DLNA · IINA · v' + window.DLNAPluginVersion;
  const ui = {};
  ['cast-folder-current', 'servers', 'discover', 'filter', 'entries', 'page-loading', 'page-title-row', 'status', 'error', 'empty', 'empty-title', 'empty-description', 'file-table', 'page-title', 'eyebrow', 'breadcrumbs', 'back', 'refresh', 'previous', 'next', 'page-info', 'forget', 'server-count', 'server-hint', 'manual-form', 'manual-address', 'manual-add'].forEach(id => { ui[id] = $(id); });
  const destinations = { dlna: $('dlna-panel'), cast: $('cast-panel'), services: $('services-panel'), settings: $('settings-panel'), help: $('help-panel') };
  let activePage = 'dlna';
  function showPage(name) {
    activePage = name;
    Object.keys(destinations).forEach(key => {
      destinations[key].hidden = key !== name;
      if (key !== 'dlna') $('nav-' + key).setAttribute('aria-current', key === name ? 'page' : 'false');
    });
    Array.from(ui.servers.children).forEach(button => button.setAttribute('aria-current', String(name === 'dlna' && button.getAttribute('data-selected') === 'true')));
  }
  ['cast', 'services', 'settings', 'help'].forEach(name => $('nav-' + name).addEventListener('click', () => showPage(name)));
  $('renderer-address-help').addEventListener('click', () => {
    showPage('help');
    const heading = $('help-renderer-title');
    if (heading.scrollIntoView) heading.scrollIntoView({ block: 'start' });
  });
  showPage('dlna');
  if (!window.iina || typeof window.iina.postMessage !== 'function') {
    ui.status.textContent = t("Install this plugin and open IINA → Plugin → Browse DLNA Servers…");
    ui.discover.disabled = true;
    ui['manual-add'].disabled = true;
    return;
  }
  const client = window.DLNAClient.createClient(window.iina, (key, parameters) => t(key, parameters));
  const servers = new Map();
  let selected = null;
  let path = [];
  let page = null;
  let previousStarts = [];
  let requestedStart = 0;
  let loading = false;
  let navigation = 0;
  let playing = false;
  let discovering = false;
  let discoveryTask = null;

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content != null) node.textContent = String(content);
    return node;
  }
  function updateLoadingIndicator() {
    const busy = loading || discovering;
    ui['page-loading'].hidden = !busy;
    ui['page-title-row'].setAttribute('aria-busy', String(busy));
  }
  function setListLoading(value) {
    ui['file-table'].setAttribute('aria-busy', String(value));
    ui.entries.hidden = false;
    updateLoadingIndicator();
    if (!value) return;
    ui.entries.setAttribute('data-reveal', 'false');
    ui.entries.replaceChildren();
    ui.empty.hidden = true;
    ui['file-table'].hidden = false;
  }
  function error(message) {
    ui.error.textContent = message || '';
    ui.error.hidden = !message;
  }
  function hostname(location) {
    try { return new URL(location).host; } catch (_) { return location; }
  }
  function updateServers() {
    updateLoadingIndicator();
    ui.servers.setAttribute('aria-busy', String(discovering));
    ui.servers.setAttribute('data-reveal', discovering && !servers.size ? 'false' : 'true');
    ui['server-count'].textContent = servers.size;
    ui.servers.replaceChildren();
    servers.forEach(server => {
      const button = element('button', 'server');
      button.type = 'button';
      const isSelected = !!(selected && selected.location === server.location);
      button.setAttribute('data-selected', String(isSelected));
      button.setAttribute('aria-controls', 'dlna-panel');
      button.setAttribute('aria-current', String(activePage === 'dlna' && isSelected));
      button.title = server.name + '\n' + server.location;
      const icon = element('span', 'ui-icon server-icon');
      icon.setAttribute('data-icon', 'server');
      icon.setAttribute('aria-hidden', 'true');
      window.DLNAIcons.decorateElement(document, icon);
      const info = element('span', 'server-info');
      info.append(element('span', 'server-name', server.name), element('span', 'server-address', hostname(server.location)));
      button.append(icon, info);
      button.addEventListener('click', () => openServer(server));
      ui.servers.append(button);
    });
    ui['server-hint'].hidden = servers.size > 0;
  }
  function addServer(server) {
    server = Object.assign({}, server);
    const existing = servers.get(server.location);
    if (existing && existing.manual) server.manual = true;
    // LOCATION may change after DHCP; a discovered UDN replaces the old saved location.
    servers.forEach((old, key) => { if (server.id && old.id === server.id && key !== server.location) { if (old.manual) server.manual = true; servers.delete(key); } });
    servers.set(server.location, server);
    updateServers();
  }
  function breadcrumbs() {
    ui.breadcrumbs.replaceChildren();
    path.forEach((part, index) => {
      if (index) {
        const separator = element('span', 'ui-icon breadcrumb-separator');
        separator.setAttribute('data-icon', 'chevron-right'); separator.setAttribute('aria-hidden', 'true'); window.DLNAIcons.decorateElement(document, separator); ui.breadcrumbs.append(separator);
      }
      const button = element('button', '', part.title);
      button.type = 'button';
      button.title = part.title;
      button.disabled = loading || index === path.length - 1;
      button.addEventListener('click', () => browse(path.slice(0, index + 1), 0));
      ui.breadcrumbs.append(button);
    });
    ui.breadcrumbs.scrollLeft = ui.breadcrumbs.scrollWidth;
  }
  function controls() {
    ui.back.disabled = loading || path.length <= 1;
    ui.refresh.disabled = loading || !selected;
    ui.filter.disabled = loading || !page;
    ui.previous.disabled = loading || !page || previousStarts.length === 0;
    ui.next.disabled = loading || !page || page.numberReturned === 0 || page.start + page.numberReturned >= page.totalMatches;
    ui['cast-folder-current'].disabled = loading || !page || !page.folderToken || remoteBusy || !selectedRenderer();
    ui.forget.hidden = !selected;
    ui.forget.disabled = loading;
    updateLoadingIndicator();
    breadcrumbs();
  }
  function empty(title, description) {
    setListLoading(false);
    ui.empty.hidden = false;
    ui['empty-title'].textContent = title;
    ui['empty-description'].textContent = description;
    ui['file-table'].hidden = true;
  }
  function size(value) {
    let number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let unit = 0;
    while (number >= 1024 && unit < units.length - 1) { number /= 1024; unit++; }
    return number.toFixed(unit > 1 ? 1 : 0) + ' ' + units[unit];
  }
  function renderEntries() {
    ui.entries.replaceChildren();
    if (!page) return;
    const query = ui.filter.value.trim().toLocaleLowerCase();
    const entries = page.entries.filter(entry => entry.title.toLocaleLowerCase().includes(query));
    if (!entries.length) {
      empty(query ? t("No matches on this page") : t("This folder is empty"), query ? t("Try another keyword, or go to another page.") : t("Go to the parent folder to browse elsewhere."));
    } else {
      ui.empty.hidden = true;
      ui['file-table'].hidden = false;
    }
    entries.forEach(entry => {
      const li = element('li');
      const button = element('button', 'entry');
      button.type = 'button';
      button.disabled = loading || (!entry.isContainer && !entry.playbackToken);
      button.title = entry.isContainer ? t('Open folder: {title}', { title: entry.title }) : (entry.playbackToken ? t('Play in IINA: {title}', { title: entry.title }) : t("No directly playable HTTP media resource"));
      const name = element('span', 'entry-name');
      const icon = element('span', 'ui-icon entry-icon');
      icon.setAttribute('data-icon', entry.isContainer ? 'folder' : (entry.mimeType || '').indexOf('audio/') === 0 ? 'music' : (entry.mimeType || '').indexOf('image/') === 0 ? 'image' : entry.playbackToken ? 'film' : 'file');
      icon.setAttribute('aria-hidden', 'true');
      window.DLNAIcons.decorateElement(document, icon);
      const text = element('span');
      const kind = entry.isContainer ? t("Folder") : entry.mimeType || t("Cannot play directly");
      text.append(element('span', 'entry-title', entry.title), element('span', 'entry-kind', kind));
      name.append(icon, text);
      const detail = entry.isContainer ? (entry.childCount == null ? t("Open folder") : t(entry.childCount === 1 ? '1 item' : '{count} items', { count: entry.childCount })) : (entry.duration || '—').replace(/\.\d+$/, '');
      button.append(name, element('span', 'entry-meta entry-duration', detail), element('span', 'entry-meta entry-size', entry.isContainer ? '—' : size(entry.size)));
      button.addEventListener('click', () => {
        if (entry.isContainer) browse(path.concat({ id: entry.id, title: entry.title }), 0);
        else play(entry);
      });
      li.append(button);
      if (entry.folderToken || entry.playbackToken) {
        const cast = element('button', 'button small cast-entry', t('Cast'));
        cast.setAttribute('data-icon', 'cast'); window.DLNAIcons.decorateElement(document, cast);
        cast.type = 'button'; cast.disabled = loading || remoteBusy || !selectedRenderer();
        cast.title = t('Cast: {title}', { title: entry.title });
        cast.setAttribute('aria-label', cast.title);
        cast.addEventListener('click', () => castMedia(entry.isContainer ? 'cast-folder' : 'cast', { token: entry.isContainer ? entry.folderToken : entry.playbackToken }, entry.title));
        li.append(cast);
      }
      ui.entries.append(li);
    });
    const end = page.start + page.numberReturned;
    ui['page-info'].textContent = page.totalMatches === 0 ? t('{count} items', { count: 0 }) : t(page.totalMatches === 1 ? '{start}–{end} / 1 item' : '{start}–{end} / {total} items', { start: page.start + 1, end: end, total: page.totalMatches }) + (query ? t(entries.length === 1 ? ' · 1 match on this page' : ' · {count} matches on this page', { count: entries.length }) : '');
  }
  async function browse(nextPath, start, history) {
    if (!selected) return;
    const generation = ++navigation;
    const server = selected;
    path = nextPath;
    previousStarts = history || [];
    requestedStart = start;
    loading = true;
    page = null;
    ui.filter.value = '';
    error('');
    controls();
    ui['page-title'].textContent = path[path.length - 1].title;
    ui.eyebrow.textContent = server.name;
    ui.status.textContent = t("Reading folder…");
    ui['page-info'].textContent = t("Loading");
    setListLoading(true);
    try {
      const result = await client.request('browse', { location: server.location, objectID: path[path.length - 1].id, start: start });
      if (generation !== navigation) return;
      page = result;
      loading = false;
      setListLoading(false);
      ui.entries.setAttribute('data-reveal', 'true');
      ui.status.textContent = t("Click a movie to open its folder playlist in IINA. Use your usual previous/next controls.");
      renderEntries();
    } catch (failure) {
      if (generation !== navigation) return;
      error(failure.message);
      ui.status.textContent = t("Failed to read folder.");
      ui['page-info'].textContent = t("Not loaded");
      empty(t("Unable to read this folder"), t('Check that the server is online, then refresh to retry.'));
    } finally {
      if (generation === navigation) { loading = false; controls(); }
    }
  }
  function openServer(server) {
    showPage('dlna');
    if (selected && selected.location === server.location && path.length) { updateServers(); return; }
    selected = server;
    updateServers();
    browse([{ id: '0', title: server.name }], 0);
  }
  async function play(entry) {
    if (playing || loading) return;
    playing = true;
    const generation = navigation;
    error('');
    ui.status.textContent = t("Preparing the folder playlist. Large folders may take a moment…");
    try {
      const result = await client.request('play', { token: entry.playbackToken });
      if (generation === navigation) ui.status.textContent = t(result.playlistCount ? (result.playlistCount === 1 ? 'Opened in IINA: {title} · 1 item in this folder' : 'Opened in IINA: {title} · {count} items in this folder') : 'Opened in IINA: {title}', { title: entry.title, count: result.playlistCount });
    } catch (failure) {
      if (generation === navigation) { ui.status.textContent = t("Failed to prepare playlist."); error(failure.message); }
    }
    finally { playing = false; }
  }
  function discover(selectPage = true) {
    if (discoveryTask) return discoveryTask;
    const pending = performDiscovery(selectPage);
    discoveryTask = pending;
    const clear = () => { if (discoveryTask === pending) discoveryTask = null; };
    pending.then(clear, clear);
    return pending;
  }
  async function performDiscovery(selectPage = true) {
    if (selectPage !== false) showPage('dlna');
    discovering = true; updateServers();
    ui.discover.disabled = true;
    ui.discover.textContent = t("Discovering…"); window.DLNAIcons.decorateElement(document, ui.discover);
    if (!selected) { error(''); ui.status.textContent = t("Looking for media servers on your network…"); }
    try {
      const result = await client.request('discover');
      // A successful scan is a snapshot, not an ever-growing device history.
      servers.forEach((server, key) => { if (!server.manual) servers.delete(key); });
      result.servers.forEach(addServer);
      if (selected && !servers.has(selected.location)) {
        ++navigation; selected = null; page = null; path = []; previousStarts = []; loading = false;
        ui['page-title'].textContent = t('Select a server');
        ui.eyebrow.textContent = t('Your local network cinema');
        ui['page-info'].textContent = t('Waiting for connection');
        empty(t('Your movies are on your network'), t('Select a server in the sidebar to browse its folders.'));
        controls();
      }
      if (!selected) ui.status.textContent = result.servers.length ? t(result.servers.length === 1 ? 'Found 1 server. Select it from the sidebar.' : 'Found {count} servers. Select one from the sidebar.', { count: result.servers.length }) : t("No servers found. Add an address manually or check Local Network permission.");
      if (result.warnings.length) {
        ui['server-hint'].hidden = false;
        ui['server-hint'].textContent = t('Some devices could not be reached: {details}', { details: result.warnings.join('; ') });
      }
    } catch (failure) { error(failure.message); }
    finally { discovering = false; updateServers(); ui.discover.disabled = false; ui.discover.textContent = t("Discover Again"); window.DLNAIcons.decorateElement(document, ui.discover); }
  }
  ui.discover.addEventListener('click', discover);
  ui.filter.addEventListener('input', renderEntries);
  function canGoBack() { return activePage === 'dlna' && !loading && !!selected && path.length > 1; }
  function backToParent() { if (canGoBack()) return browse(path.slice(0, -1), 0); }
  ui.back.addEventListener('click', backToParent);
  destinations.dlna.addEventListener('wheel', window.DLNASwipeBack.createSwipeBack({ canGoBack, onBack: backToParent }), { passive: false });
  ui.refresh.addEventListener('click', () => browse(path, requestedStart, previousStarts.slice()));
  ui.previous.addEventListener('click', () => browse(path, previousStarts[previousStarts.length - 1], previousStarts.slice(0, -1)));
  ui.next.addEventListener('click', () => browse(path, page.start + page.numberReturned, previousStarts.concat(page.start)));
  ui['manual-form'].addEventListener('submit', async event => {
    event.preventDefault();
    showPage('dlna');
    ui['manual-add'].disabled = true;
    error('');
    try {
      const server = await client.request('describe', { location: ui['manual-address'].value.trim() });
      server.manual = true;
      addServer(server);
      $('manual-panel').open = false;
      ui['manual-address'].value = '';
      openServer(server);
    } catch (failure) { error(failure.message); }
    finally { ui['manual-add'].disabled = false; }
  });
  ui.forget.addEventListener('click', async () => {
    if (!selected) return;
    const location = selected.location;
    try {
      await client.request('forget', { location: location });
      servers.delete(location);
      ++navigation;
      selected = null; page = null; path = []; previousStarts = [];
      ui['page-title'].textContent = t("Select a server");
      ui.eyebrow.textContent = t("Your local network cinema");
      ui.status.textContent = t("Saved server removed. Discover again to find online devices.");
      ui['page-info'].textContent = t("Waiting for connection");
      error('');
      empty(t("Your movies are on your network"), t("Select a server in the sidebar to browse its folders."));
      updateServers(); controls();
    } catch (failure) { error(failure.message); }
  });
  const extraIDs = ['cast-local-file', 'cast-local-folder', 'remote-previous', 'remote-next', 'queue-status', 'shortcut-key', 'shortcut-ctrl', 'shortcut-alt', 'shortcut-shift', 'shortcut-meta', 'shortcut-preview', 'shortcut-save', 'shortcut-reset', 'shortcut-status', 'language', 'device-name', 'save-settings', 'enable-server', 'enable-renderer', 'service-start', 'service-stop', 'service-refresh', 'service-status', 'service-error', 'settings-error', 'shares', 'renderer', 'renderer-discover', 'renderer-form', 'renderer-address', 'renderer-add', 'remote-play', 'remote-pause', 'remote-stop', 'remote-status', 'remote-seconds', 'remote-seek', 'remote-volume', 'remote-volume-set', 'remote-muted', 'cast-status', 'cast-error'];
  extraIDs.forEach(id => { ui[id] = $(id); });
  const shortcutModifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  let shortcutBusy = false, shortcutSaved = false;
  const shortcutKeys = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('').concat(Array.from({ length: 12 }, (_, i) => 'F' + (i + 1)));
  shortcutKeys.forEach(key => { const option = element('option', '', key.toUpperCase()); option.value = key; ui['shortcut-key'].append(option); });
  function editedShortcut() {
    return shortcutModifiers.filter(key => ui['shortcut-' + key.toLowerCase()].checked).concat(ui['shortcut-key'].value).join('+');
  }
  function renderShortcut() {
    const symbols = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' };
    ui['shortcut-preview'].textContent = shortcutModifiers.filter(key => ui['shortcut-' + key.toLowerCase()].checked).map(key => symbols[key]).join('') + ui['shortcut-key'].value.toUpperCase();
    ui['shortcut-key'].disabled = shortcutBusy;
    shortcutModifiers.forEach(key => { ui['shortcut-' + key.toLowerCase()].disabled = shortcutBusy; });
    ui['shortcut-save'].disabled = shortcutBusy || !(ui['shortcut-meta'].checked || ui['shortcut-ctrl'].checked);
    ui['shortcut-reset'].disabled = shortcutBusy;
    ui['shortcut-status'].textContent = shortcutSaved ? t('Shortcut saved.') : '';
  }
  function applyShortcut(settings) {
    const parts = (settings.browserShortcut || 'Shift+Meta+b').split('+');
    ui['shortcut-key'].value = parts.pop();
    shortcutModifiers.forEach(key => { ui['shortcut-' + key.toLowerCase()].checked = parts.includes(key); });
    renderShortcut();
  }
  async function saveShortcut(reset) {
    if (shortcutBusy) return;
    shortcutBusy = true; shortcutSaved = false; panelError('settings-error'); renderShortcut();
    try {
      const settings = await client.request(reset ? 'reset-shortcut' : 'set-shortcut', reset ? {} : { shortcut: editedShortcut() });
      applyShortcut(settings); shortcutSaved = true;
    } catch (failure) { panelError('settings-error', failure); }
    finally { shortcutBusy = false; renderShortcut(); }
  }
  ['key', 'ctrl', 'alt', 'shift', 'meta'].forEach(key => ui['shortcut-' + key].addEventListener('change', () => { shortcutSaved = false; renderShortcut(); }));
  ui['shortcut-save'].addEventListener('click', () => saveShortcut(false));
  ui['shortcut-reset'].addEventListener('click', () => saveShortcut(true));
  applyShortcut({});
  const renderers = new Map();
  let service = { running: false, server: false, renderer: false, shares: [] };
  let serviceBusy = false, remoteBusy = false;
  let languagePreference = 'auto';
  let serviceMessage = ['Services are stopped.'];
  let castMessage = ['Select a playback device, then use a Cast button.'];
  let remoteState = null, castQueue = null;
  function panelError(id, failure) {
    ui[id].textContent = failure ? failure.message : '';
    ui[id].hidden = !failure;
  }
  function selectedRenderer() { return renderers.get(ui.renderer.value); }
  function remoteControls() {
    const disabled = remoteBusy || !selectedRenderer();
    ui.renderer.disabled = remoteBusy;
    ['remote-play', 'remote-pause', 'remote-stop', 'remote-status', 'remote-seek', 'remote-volume-set', 'remote-muted'].forEach(id => { ui[id].disabled = disabled; });
    ui['remote-previous'].disabled = disabled || !castQueue || (!castQueue.active && castQueue.autoAdvance !== 'complete') || castQueue.index <= 0;
    ui['remote-next'].disabled = disabled || !castQueue || (!castQueue.active && castQueue.autoAdvance !== 'complete') || castQueue.index + 1 >= castQueue.count;
    ['cast-local-file', 'cast-local-folder'].forEach(id => { ui[id].disabled = disabled || serviceBusy || !service.running || !service.server; });
    ui['cast-folder-current'].disabled = disabled || loading || !page || !page.folderToken;
    renderEntries();
    renderShares();
  }
  function renderMessages() {
    ui['service-status'].textContent = t(...serviceMessage);
    ui['queue-status'].textContent = castQueue && castQueue.count ? t('Cast queue: {index} / {count} · {title}', { index: castQueue.index + 1, count: castQueue.count, title: castQueue.currentTitle }) + (castQueue.error ? ' · ' + t(castQueue.error) : '') : '';
    if (remoteState) {
      const states = { PLAYING: 'Playing', STOPPED: 'Stopped', PAUSED_PLAYBACK: 'Paused', NO_MEDIA_PRESENT: 'No media', TRANSITIONING: 'Transitioning' };
      const state = states[remoteState.CurrentTransportState];
      ui['cast-status'].textContent = t('Remote: {state} · {position} / {duration} · Volume {volume} · {mute}', {
        state: t(state || 'Unknown'), position: remoteState.RelTime || '—', duration: remoteState.TrackDuration || '—',
        volume: remoteState.CurrentVolume == null ? '—' : remoteState.CurrentVolume,
        mute: remoteState.CurrentMute == null ? t('Unknown') : t(String(remoteState.CurrentMute) === '1' || String(remoteState.CurrentMute).toLowerCase() === 'true' ? 'Muted' : 'Unmuted')
      });
    } else ui['cast-status'].textContent = t(...castMessage);
  }
  function renderShares() {
    ui.shares.replaceChildren();
    (service.shares || []).forEach(share => {
      const row = element('li');
      row.append(element('span', 'share-title', share.title), element('span', 'entry-meta', size(share.size)));
      const cast = element('button', 'button small', t('Cast'));
      cast.setAttribute('data-icon', 'cast'); window.DLNAIcons.decorateElement(document, cast);
      cast.type = 'button'; cast.disabled = remoteBusy || serviceBusy || !selectedRenderer();
      cast.title = t('Cast: {title}', { title: share.title });
      cast.setAttribute('aria-label', cast.title);
      cast.addEventListener('click', () => castMedia('cast-local', { id: share.id }, share.title));
      const remove = element('button', 'button small', t('Unshare'));
      remove.setAttribute('data-icon', 'trash'); window.DLNAIcons.decorateElement(document, remove);
      remove.type = 'button'; remove.disabled = serviceBusy;
      remove.setAttribute('aria-label', t('Unshare: {title}', { title: share.title }));
      remove.addEventListener('click', () => serviceRequest('unshare-local', { id: share.id }));
      row.append(cast, remove); ui.shares.append(row);
    });
    if (!(service.shares || []).length) ui.shares.append(element('li', 'panel-note', t('No local files shared.')));
  }
  function renderService() {
    ui['enable-server'].disabled = serviceBusy || service.running;
    ui['enable-renderer'].disabled = serviceBusy || service.running;
    ui['service-start'].disabled = serviceBusy || service.running || !(ui['enable-server'].checked || ui['enable-renderer'].checked);
    ui['service-stop'].disabled = serviceBusy || !service.running;
    ui['service-refresh'].disabled = serviceBusy;
    renderMessages(); remoteControls();
  }
  function applyService(status) {
    service = status || { running: false, server: false, renderer: false, shares: [] };
    serviceMessage = service.running ? ['Services running · File sharing: {server} · Receiver: {renderer}', { server: t(service.server ? 'On' : 'Off'), renderer: t(service.renderer ? 'On' : 'Off') }] : ['Services are stopped.'];
    if (service.running) { ui['enable-server'].checked = !!service.server; ui['enable-renderer'].checked = !!service.renderer; }
    renderService();
  }
  async function serviceRequest(action, payload) {
    if (serviceBusy) return;
    serviceBusy = true; panelError('service-error'); renderService();
    try {
      applyService(await client.request(action, payload, 45000));
      if (action === 'service-stop' && !service.running) {
        // An earlier scan may still contain the now-stopped service. Wait for
        // it before requesting one fresh snapshot, without changing pages.
        if (discoveryTask) await discoveryTask;
        await discover(false);
      }
    }
    catch (failure) { panelError('service-error', failure); }
    finally { serviceBusy = false; renderService(); }
  }
  function renderRendererOptions() {
    const previous = ui.renderer.value;
    ui.renderer.replaceChildren();
    const placeholder = element('option', '', t('Select a playback device'));
    placeholder.value = ''; ui.renderer.append(placeholder);
    renderers.forEach(renderer => { const option = element('option', '', renderer.name || t('Device')); option.value = renderer.location; ui.renderer.append(option); });
    ui.renderer.value = renderers.has(previous) ? previous : '';
    remoteControls();
  }
  async function castMedia(action, payload, title) {
    const renderer = selectedRenderer();
    if (!renderer || remoteBusy) return;
    showPage('cast');
    remoteBusy = true; remoteState = null; panelError('cast-error');
    castMessage = ['Sending to {device}…', { device: renderer.name || t('Device') }]; renderMessages(); remoteControls();
    try {
      const result = await client.request(action, Object.assign({ renderer: renderer.location }, payload), action === 'cast-folder' ? 180000 : 45000);
      if (result === null) { castMessage = ['Selection canceled.']; return; }
      castQueue = result.queue || null;
      castMessage = ['Sent {title} to {device}.', { title: title, device: renderer.name || t('Device') }];
    } catch (failure) { castMessage = ['Remote playback failed.']; panelError('cast-error', failure); }
    finally { remoteBusy = false; renderMessages(); remoteControls(); }
  }
  async function rendererControl(action, arguments_) {
    const renderer = selectedRenderer();
    if (!renderer || remoteBusy) return;
    remoteBusy = true; panelError('cast-error'); remoteControls();
    try {
      const result = await client.request('renderer-control', Object.assign({ renderer: renderer.location, action: action }, arguments_), 45000);
      if (result.queue) castQueue = result.queue;
      if (action === 'status') {
        remoteState = result;
        if (result.CurrentVolume != null) ui['remote-volume'].value = result.CurrentVolume;
        if (result.CurrentMute != null) ui['remote-muted'].checked = ['1', 'true'].includes(String(result.CurrentMute).toLowerCase());
      } else { remoteState = null; castMessage = ['Remote command completed. Refresh playback status for current state.']; }
    } catch (failure) { remoteState = null; castMessage = ['Remote command failed.']; panelError('cast-error', failure); }
    finally { remoteBusy = false; renderMessages(); remoteControls(); }
  }
  function numberArgument(id, maximum) {
    const raw = ui[id].value.trim();
    const number = Number(raw);
    if (!raw || !Number.isFinite(number) || number < 0 || number > maximum) {
      panelError('cast-error', new Error(t('Enter a valid number from {min} to {max}.', { min: 0, max: maximum })));
      return null;
    }
    return number;
  }
  ui['enable-server'].addEventListener('change', renderService);
  ui['enable-renderer'].addEventListener('change', renderService);
  ui['service-start'].addEventListener('click', () => serviceRequest('service-start', { server: !!ui['enable-server'].checked, renderer: !!ui['enable-renderer'].checked }));
  ui['service-stop'].addEventListener('click', () => serviceRequest('service-stop'));
  ui['service-refresh'].addEventListener('click', () => serviceRequest('service-status'));
  ui['save-settings'].addEventListener('click', async () => {
    ui['save-settings'].disabled = true; panelError('settings-error');
    try { const settings = await client.request('save-settings', { deviceName: ui['device-name'].value.trim() }); ui['device-name'].value = settings.deviceName; }
    catch (failure) { panelError('settings-error', failure); }
    finally { ui['save-settings'].disabled = false; }
  });
  ui.language.addEventListener('change', async () => {
    ui.language.disabled = true; panelError('settings-error');
    try { const settings = await client.request('set-language', { language: ui.language.value }); applyLanguage(settings); }
    catch (failure) { ui.language.value = languagePreference; panelError('settings-error', failure); }
    finally { ui.language.disabled = false; }
  });
  ui.renderer.addEventListener('change', () => { remoteState = null; castQueue = null; castMessage = ['Select a playback device, then use a Cast button.']; panelError('cast-error'); renderMessages(); remoteControls(); });
  ui['renderer-discover'].addEventListener('click', async () => {
    ui['renderer-discover'].disabled = true; panelError('cast-error');
    try {
      const result = await client.request('renderers');
      (result.renderers || []).forEach(renderer => renderers.set(renderer.location, renderer));
      renderRendererOptions(); remoteState = null;
      castMessage = result.renderers.length ? ['Found {count} playback devices.', { count: result.renderers.length }] : ['No playback devices found. Enter a description URL manually.'];
      if ((result.warnings || []).length) panelError('cast-error', new Error(t('Some devices could not be reached: {details}', { details: result.warnings.join('; ') })));
      renderMessages();
    } catch (failure) { panelError('cast-error', failure); }
    finally { ui['renderer-discover'].disabled = false; }
  });
  ui['renderer-form'].addEventListener('submit', async event => {
    event.preventDefault(); ui['renderer-add'].disabled = true; panelError('cast-error');
    try {
      const renderer = await client.request('renderer-describe', { location: ui['renderer-address'].value.trim() });
      renderers.set(renderer.location, renderer); renderRendererOptions(); ui.renderer.value = renderer.location;
      ui['renderer-address'].value = ''; remoteState = null; remoteControls(); renderMessages();
    } catch (failure) { panelError('cast-error', failure); }
    finally { ui['renderer-add'].disabled = false; }
  });
  ui['cast-folder-current'].addEventListener('click', () => { if (page && page.folderToken) return castMedia('cast-folder', { token: page.folderToken }, path.length ? path[path.length - 1].title : t('Folder playlist')); });
  ['file', 'folder'].forEach(kind => ui['cast-local-' + kind].addEventListener('click', async () => {
    await castMedia('cast-local-' + kind, {}, t(kind === 'folder' ? 'Local folder' : 'Local file'));
    try { applyService(await client.request('service-status')); } catch (_) {}
  }));
  ['previous', 'next', 'play', 'pause', 'stop', 'status'].forEach(action => ui['remote-' + action].addEventListener('click', () => rendererControl(action)));
  ui['remote-seek'].addEventListener('click', () => { const seconds = numberArgument('remote-seconds', 2147483647); if (seconds !== null) return rendererControl('seek', { seconds: seconds }); });
  ui['remote-volume-set'].addEventListener('click', () => { const volume = numberArgument('remote-volume', 100); if (volume !== null) return rendererControl('volume', { volume: Math.round(volume) }); });
  ui['remote-muted'].addEventListener('change', () => rendererControl('mute', { muted: !!ui['remote-muted'].checked }));
  function applyLanguage(settings) {
    const dynamicIDs = ['status', 'page-info', 'empty-title', 'empty-description', 'error', 'server-hint', 'cast-error', 'service-error', 'settings-error'];
    const dynamic = dynamicIDs.map(id => {
      const text = ui[id].textContent;
      let message = localizedMessages.get(text);
      if (!message) {
        const catalog = window.DLNAI18n.catalogs[translator.locale];
        const key = Object.keys(catalog).find(key => catalog[key] === text);
        if (key) message = [key];
      }
      return [id, message];
    });
    translator = window.DLNAI18n.createTranslator([settings.locale]);
    window.DLNAI18n.translateDocument(document, translator);
  window.DLNAIcons.decorate(document);
    languagePreference = settings.language || 'auto';
    ui.language.value = languagePreference;
    dynamic.forEach(([id, message]) => { if (message) ui[id].textContent = t(message[0], message[1]); });
    if (selected) { ui['page-title'].textContent = path.length ? path[path.length - 1].title : selected.name; ui.eyebrow.textContent = selected.name; }
    ui.discover.textContent = t(ui.discover.disabled ? 'Discovering…' : 'Discover Again'); window.DLNAIcons.decorateElement(document, ui.discover);
    updateServers(); controls(); renderEntries(); renderRendererOptions(); applyService(service); renderShortcut();
  }
  renderRendererOptions(); renderService();
  const queueTimer = setInterval(async () => {
    const renderer = selectedRenderer();
    if (!renderer || !castQueue || castQueue.count < 2 || remoteBusy) return;
    try {
      const queue = await client.request('cast-queue', { renderer: renderer.location }, 5000);
      if (selectedRenderer() && selectedRenderer().location === renderer.location) { castQueue = queue; renderMessages(); remoteControls(); }
    } catch (_) { /* Explicit controls still report their errors. */ }
  }, 2500);
  if (queueTimer && queueTimer.unref) queueTimer.unref();

  (async function initialize() {
    try {
      const settings = await client.request('settings');
      ui['device-name'].value = settings.deviceName;
      applyShortcut(settings);
      applyLanguage(settings);
      applyService(await client.request('service-status'));
    } catch (failure) { error(failure.message); }
    try {
      const locations = await client.request('saved');
      locations.forEach(location => addServer({ name: hostname(location), location: location, manual: true }));
    } catch (failure) { error(failure.message); }
    await discover(false);
  })();
})();
