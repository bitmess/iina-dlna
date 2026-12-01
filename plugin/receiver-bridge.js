// Addresses a dedicated managed player by numeric ID. LAN clients can never pick
// a player/window ID, and ordinary local-file windows are never controlled here.
function createReceiverBridge(api, options) {
  let playerID = null, label = null, serial = 0;
  const pending = new Map();
  function matches(message) { return message && label && message.label === label; }
  function release(stopPlayer = true) {
    if (playerID !== null && stopPlayer) {
      try { api.global.postMessage(playerID, 'receiver-release', { label }); } catch (_) {}
    }
    playerID = null; label = null;
    pending.forEach(item => { clearTimeout(item.timer); item.reject(new Error('The receiver is not active.')); });
    pending.clear();
  }
  api.global.onMessage('receiver-result', result => {
    if (!matches(result)) return;
    const item = pending.get(result.id);
    if (!item) return;
    pending.delete(result.id); clearTimeout(item.timer);
    if (result.ok === true) item.resolve(result.state);
    else item.reject(new Error(result.error || 'Invalid remote playback command.'));
  });
  api.global.onMessage('receiver-state', message => {
    if (matches(message) && options.onState) options.onState(message.state);
  });
  api.global.onMessage('receiver-detached', message => { if (matches(message)) release(false); });
  return {
    release,
    command: event => {
      if (!event || typeof event.id !== 'string' || event.id.length > 128 ||
          !['setURI', 'play', 'pause', 'stop', 'seek', 'setVolume', 'setMute', 'next', 'previous', 'setPlayMode'].includes(event.command)) {
        return Promise.reject(new Error('Invalid remote playback command.'));
      }
      if (playerID === null) {
        label = 'dlna-receiver-' + Date.now() + '-' + (++serial);
        playerID = api.global.createPlayerInstance({ label, disableUI: false, enablePlugins: true });
        if (!Number.isSafeInteger(playerID) || playerID < 1) { playerID = null; label = null; return Promise.reject(new Error('IINA could not create a player.')); }
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(event.id);
          reject(new Error('Remote playback command timed out.'));
        }, 5000);
        pending.set(event.id, { resolve, reject, timer });
        try { api.global.postMessage(playerID, 'receiver-command', { id: event.id, command: event.command, arguments: event.arguments || {} }); }
        catch (_) { clearTimeout(timer); pending.delete(event.id); reject(new Error('The receiver is not active.')); }
      });
    }
  };
}
module.exports = { createReceiverBridge };
