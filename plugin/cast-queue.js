const { isHTTP } = require('./directory-playlist.js');
const MESSAGES = {
  invalidQueue: 'Choose between 1 and 10000 playable HTTP media items.',
  queueBoundary: 'There is no media item in that direction.',
  queueInactive: 'Start casting a queue before changing items.',
  queueDetached: 'The renderer selected different media. Start casting again to resume this queue.',
  queueCastFailed: 'Could not cast this item. Check the renderer connection and try again.',
  queueStatusFailed: 'Could not check playback. Check the renderer connection.',
  queueDisposed: 'Casting queues have been closed.'
};
function failure(code) { const error = new Error(MESSAGES[code]); error.code = code; return error; }
function seconds(value) {
  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(value || '');
  return match && Number(match[2]) < 60 && Number(match[3]) < 60 ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
}
function sameURI(a, b) { try { return decodeURI(a) === decodeURI(b); } catch (_) { return a === b; } }
function createCastQueues(adapter) {
  const states = new Map(), tails = new Map(), polls = new Map();
  let disposed = false;
  function snapshot(renderer) {
    const state = states.get(renderer);
    if (!state) return { renderer, active: false, index: -1, count: 0, title: '', currentTitle: '', titles: [], autoAdvance: 'manual', error: '', errorCode: '' };
    return { renderer, active: state.active, index: state.index, count: state.entries.length, title: state.title,
      currentTitle: state.entries[state.index].title, titles: state.entries.map(item => item.title),
      autoAdvance: state.autoAdvance, error: state.errorCode ? MESSAGES[state.errorCode] : '', errorCode: state.errorCode };
  }
  function changed(renderer) { if (adapter.onChange) adapter.onChange(snapshot(renderer)); }
  function serialize(renderer, work) {
    const previous = tails.get(renderer);
    const next = (previous ? previous.catch(() => {}) : Promise.resolve()).then(work);
    tails.set(renderer, next);
    const clear = () => { if (tails.get(renderer) === next) tails.delete(renderer); };
    next.then(clear, clear);
    return next;
  }
  function live(renderer, state) { return !disposed && states.get(renderer) === state; }
  async function castIndex(renderer, state, index) {
    if (!live(renderer, state)) return snapshot(renderer);
    const previousURI = state.currentURI || '';
    try { await adapter.cast(renderer, state.entries[index]); }
    catch (_) {
      if (!live(renderer, state)) return snapshot(renderer);
      state.errorCode = 'queueCastFailed'; state.autoAdvance = 'error'; state.suppressed = true;
      changed(renderer); throw failure('queueCastFailed');
    }
    if (live(renderer, state)) {
      state.transitionFrom = previousURI; state.transitionUntil = Date.now() + 15000; state.currentURI = state.entries[index].url;
      state.active = true; state.index = index; state.observedPlaying = false; state.nearEnd = false; state.suppressed = false;
      state.errorCode = ''; state.autoAdvance = state.entries.length === 1 ? 'singleItem' : 'waitingForPlayback'; changed(renderer);
    }
    return snapshot(renderer);
  }
  async function start(renderer, entries, title = '') {
    if (disposed) throw failure('queueDisposed');
    if (typeof renderer !== 'string' || !renderer || !Array.isArray(entries) || entries.length < 1 || entries.length > 10000 || entries.some(item => !item || !isHTTP(item.url) || item.url.length > 16384 || typeof item.title !== 'string' || !item.title.trim())) throw failure('invalidQueue');
    const previousState = states.get(renderer);
    const state = { currentURI: previousState && previousState.currentURI || '', entries: entries.map(item => ({ url: item.url, title: item.title, mimeType: item.mimeType || 'application/octet-stream' })), title: typeof title === 'string' ? title : '', index: 0, active: true, observedPlaying: false, nearEnd: false, suppressed: false, autoAdvance: 'waitingForPlayback', errorCode: '' };
    states.set(renderer, state);
    return serialize(renderer, () => castIndex(renderer, state, 0));
  }
  function step(renderer, delta) {
    const state = states.get(renderer);
    if (state && state.active && state.index + delta >= 0 && state.index + delta < state.entries.length) state.suppressed = true;
    return serialize(renderer, () => {
      if (disposed) throw failure('queueDisposed');
      if (!state || !live(renderer, state) || (!state.active && state.autoAdvance !== 'complete')) throw failure('queueInactive');
      const index = state.index + delta;
      if (index < 0 || index >= state.entries.length) throw failure('queueBoundary');
      return castIndex(renderer, state, index);
    });
  }
  function manual(renderer, action) {
    const state = states.get(renderer); if (!state) return;
    if (action === 'play' && state.autoAdvance === 'complete') state.active = true;
    if (['pause', 'stop', 'play', 'seek'].includes(action)) {
      if (action !== 'seek') state.suppressed = action !== 'play'; state.nearEnd = false; state.observedPlaying = false;
      state.autoAdvance = action === 'play' ? 'waitingForPlayback' : 'manual'; changed(renderer);
    }
  }
  function poll(renderer) {
    if (polls.has(renderer)) return polls.get(renderer);
    const state = states.get(renderer);
    if (!state || !state.active || disposed || state.entries.length < 2 || state.suppressed) return Promise.resolve(snapshot(renderer));
    const pending = serialize(renderer, async () => {
      if (!live(renderer, state) || !state.active || state.suppressed) return snapshot(renderer);
      let status;
      try { status = await adapter.status(renderer); }
      catch (_) { if (live(renderer, state)) { state.errorCode = 'queueStatusFailed'; state.autoAdvance = 'error'; state.suppressed = true; changed(renderer); } return snapshot(renderer); }
      if (!live(renderer, state) || state.suppressed) return snapshot(renderer);
      const uri = status.TrackURI;
      if (uri && !sameURI(uri, state.entries[state.index].url)) {
        // Ignore the previous track while a renderer transitions after our own next command.
        if (!state.observedPlaying && Date.now() < state.transitionUntil && state.transitionFrom && sameURI(uri, state.transitionFrom)) return snapshot(renderer);
        state.active = false; state.errorCode = 'queueDetached'; state.autoAdvance = 'detached'; changed(renderer); return snapshot(renderer);
      }
      if (status.CurrentTransportState === 'PLAYING') {
        const duration = seconds(status.TrackDuration), position = seconds(status.RelTime);
        state.observedPlaying = true; state.nearEnd = duration > 0 && position > 0 && position >= Math.max(0, duration - 5);
        state.autoAdvance = duration > 0 ? 'watching' : 'unknownDuration'; changed(renderer);
      } else if (status.CurrentTransportState === 'STOPPED' && state.observedPlaying && state.nearEnd) {
        if (state.index + 1 < state.entries.length) return castIndex(renderer, state, state.index + 1);
        state.active = false; state.autoAdvance = 'complete'; changed(renderer);
      }
      return snapshot(renderer);
    });
    polls.set(renderer, pending);
    const clear = () => { if (polls.get(renderer) === pending) polls.delete(renderer); };
    pending.then(clear, clear);
    return pending;
  }
  const interval = adapter.pollIntervalMs == null ? 2000 : adapter.pollIntervalMs;
  let cursor = 0;
  const timer = interval > 0 ? setInterval(() => {
    if (polls.size) return;
    const active = Array.from(states.keys()).filter(renderer => { const state = states.get(renderer); return state.active && !state.suppressed && state.entries.length > 1; });
    if (active.length) poll(active[(cursor++) % active.length]).catch(() => {});
  }, interval) : null;
  if (timer && timer.unref) timer.unref();
  return { start, snapshot, next: renderer => step(renderer, 1), previous: renderer => step(renderer, -1), manual, poll,
    clear: renderer => { states.delete(renderer); changed(renderer); },
    dispose: () => { disposed = true; if (timer !== null) clearInterval(timer); states.clear(); } };
}
module.exports = { createCastQueues };
