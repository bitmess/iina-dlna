const { isHTTP } = require('./directory-playlist.js');

function createReceiverPlayer(api) {
  const label = api.global.getLabel();
  if (typeof label !== 'string' || label.indexOf('dlna-receiver-') !== 0) return () => {};
  let media = { url: '', title: '', metadata: '' };
  let desired = 'NO_MEDIA_PRESENT';
  let started = false;
  let seekPending = null;
  let playMode = 'NORMAL';
  let released = false;
  let lastState = '';
  const ownedURLs = [];
  const numeric = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

  function snapshot() {
    const status = api.core.status;
    let transport = desired;
    if (desired !== 'TRANSITIONING' && started && !status.idle) transport = status.paused ? 'PAUSED_PLAYBACK' : 'PLAYING';
    else if (started && status.idle && desired !== 'TRANSITIONING') transport = media.url ? 'STOPPED' : 'NO_MEDIA_PRESENT';
    return { transportState: transport, url: media.url, title: media.title, metadata: media.metadata,
      position: Math.max(0, seekPending === null ? (started ? numeric(status.position) : 0) : seekPending),
      duration: Math.max(0, started ? numeric(status.duration) : 0),
      volume: Math.max(0, Math.min(100, Math.round(numeric(api.mpv.getNumber('volume'), 100)))),
      muted: api.mpv.getFlag('mute') === true, playMode };
  }
  function publish() {
    if (released || currentWindowWasReused()) return;
    if (started && api.mpv.getFlag('eof-reached') === true) { started = false; desired = 'STOPPED'; }
    const state = snapshot();
    const json = JSON.stringify(state);
    if (json !== lastState) { lastState = json; api.global.postMessage('receiver-state', { label, state }); }
  }
  function actualLocation() {
    const raw = typeof api.mpv.getString === 'function' ? api.mpv.getString('path') : null;
    return { url: raw || api.core.status.url, raw: !!raw };
  }
  function matches(location, expected) {
    if (typeof location.url !== 'string' || !location.url) return true;
    try {
      return location.raw ? decodeURI(location.url) === decodeURI(expected) : location.url === decodeURIComponent(expected);
    } catch (_) { return location.url === expected; }
  }
  function windowIsOwned() {
    const location = actualLocation();
    const locations = [location, { url: api.core.status.url, raw: false }];
    return locations.every(value => !value.url || ownedURLs.some(url => matches(value, url)));
  }
  function dispose(stopMedia = false) {
    if (released) return;
    const mayStop = stopMedia && started && windowIsOwned();
    released = true;
    clearInterval(timer);
    if (mayStop) api.core.stop();
  }
  function currentWindowWasReused() {
    if (released) return true;
    if (!windowIsOwned()) {
      dispose(false);
      api.global.postMessage('receiver-detached', { label });
      return true;
    }
    return false;
  }
  function command(name, args) {
    if (released || currentWindowWasReused()) throw new Error('The receiver is not active.');
    switch (name) {
      case 'setURI':
        if (!isHTTP(args.url) || args.url.length > 8192) throw new Error('The URL must use HTTP/HTTPS and contain no credentials or fragment.');
        if (started) api.core.stop();
        media = { url: args.url, title: typeof args.title === 'string' ? args.title.slice(0, 1024) : '', metadata: typeof args.metadata === 'string' ? args.metadata.slice(0, 262144) : '' };
        started = false; seekPending = null; desired = 'STOPPED';
        break;
      case 'play':
        if (!media.url) throw new Error('No media has been selected.');
        if (!started || api.core.status.idle) {
          ownedURLs.push(media.url);
          if (ownedURLs.length > 64) ownedURLs.shift();
          desired = 'TRANSITIONING'; started = true; api.core.open(media.url);
        } else { desired = 'PLAYING'; api.core.resume(); }
        break;
      case 'pause': desired = 'PAUSED_PLAYBACK'; api.core.pause(); break;
      case 'stop':
        desired = media.url ? 'STOPPED' : 'NO_MEDIA_PRESENT';
        if (started) api.core.stop();
        started = false; seekPending = null;
        break;
      case 'seek':
        if (typeof args.seconds !== 'number' || !Number.isFinite(args.seconds) || args.seconds < 0) throw new Error('Invalid playback position.');
        if (!media.url) throw new Error('No media has been selected.');
        if (started && !api.core.status.idle) api.core.seekTo(args.seconds);
        else seekPending = args.seconds;
        break;
      case 'setVolume':
        if (typeof args.volume !== 'number' || !Number.isFinite(args.volume) || args.volume < 0 || args.volume > 100) throw new Error('Invalid volume.');
        api.mpv.set('volume', args.volume); break;
      case 'setMute':
        if (typeof args.muted !== 'boolean') throw new Error('Invalid mute value.');
        api.mpv.set('mute', args.muted); break;
      case 'setPlayMode':
        if (!['NORMAL', 'REPEAT_ONE', 'REPEAT_ALL'].includes(args.mode)) throw new Error('Invalid playback mode.');
        playMode = args.mode;
        api.mpv.set('loop-file', playMode === 'REPEAT_ONE' ? 'inf' : 'no');
        api.mpv.set('loop-playlist', playMode === 'REPEAT_ALL' ? 'inf' : 'no');
        break;
      case 'next':
      case 'previous': {
        const queue = api.playlist.list();
        const index = queue.findIndex(item => item.isPlaying || item.isCurrent);
        const next = index + (name === 'next' ? 1 : -1);
        if (index < 0 || next < 0 || next >= queue.length) throw new Error(name === 'next' ? 'No next media is available.' : 'No previous media is available.');
        if (name === 'next') api.playlist.playNext(); else api.playlist.playPrevious();
        break;
      }
      default: throw new Error('Invalid remote playback command.');
    }
    return snapshot();
  }
  api.global.onMessage('receiver-command', event => {
    if (!event || typeof event.id !== 'string') return;
    try {
      const state = command(event.command, event.arguments || {});
      api.global.postMessage('receiver-result', { label, id: event.id, ok: true, state });
      publish();
    } catch (error) {
      api.global.postMessage('receiver-result', { label, id: event.id, ok: false, error: error && error.message ? error.message : String(error) });
    }
  });
  api.global.onMessage('receiver-release', () => dispose(true));
  api.event.on('mpv.file-loaded', () => {
    if (released || currentWindowWasReused() || !started || !matches(actualLocation(), media.url)) return;
    if (seekPending !== null) { api.core.seekTo(seekPending); seekPending = null; }
    if (desired === 'PAUSED_PLAYBACK' || desired === 'STOPPED') api.core.pause();
    else { desired = 'PLAYING'; api.core.resume(); }
    publish();
  });
  api.event.on('mpv.end-file', publish);
  const timer = setInterval(() => { if (!currentWindowWasReused()) publish(); }, 1000);
  return dispose;
}
module.exports = { createReceiverPlayer };
