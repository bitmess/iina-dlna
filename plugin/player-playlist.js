const { isHTTP, MAX_DIRECTORY_ENTRIES } = require('./directory-playlist.js');

function createPlayerPlaylist(api) {
  const label = api.global.getLabel();
  if (typeof label !== 'string' || label.indexOf('dlna-directory-') !== 0) return;
  let pending = null;
  let finished = false;

  function acknowledge(ok, error) {
    api.global.postMessage('directory-playlist-result', { label, ok, error: error || null });
  }

  function install() {
    if (!pending || finished) return;
    const payload = pending;
    try {
      if (Date.now() >= payload.expiresAt) throw new Error('Player initialization expired. Open the movie again.');
      const initial = api.mpv.getNative('playlist');
      if (!Array.isArray(initial) || initial.length === 0 || api.playlist.list().length === 0) return;
      finished = true;
      pending = null;
      const selected = payload.entries[payload.selectedIndex];
      if (initial.length !== 1 || initial[0].filename !== selected.url) {
        throw new Error('The initial player playlist has changed. Open the movie again from DLNA.');
      }
      // Use IINA's API so its cached list and playlist panel get normal notifications.
      // The native API accepts arrays. Batch siblings to avoid rebuilding IINA's
      // entire cached playlist for every individual addition.
      const siblings = payload.entries.filter((_, index) => index !== payload.selectedIndex).map(entry => entry.url);
      if (siblings.length) {
        if (api.playlist.add(siblings, -1) === false) throw new Error('IINA could not add the sibling media.');
        // add() refreshes IINA's cache before appending. An empty batch refreshes
        // that cache and sends one UI notification without changing the queue.
        // This also works when the playlist sidebar has never been opened.
        if (api.playlist.add([], -1) === false) throw new Error('IINA could not synchronize the playlist.');
        if (payload.selectedIndex > 0) {
          // mpv moves before the old target entry (not to its final index).
          // Move near the target, then move the last preceding sibling before it.
          // Both destinations stay below count, including a last-item selection.
          if (payload.selectedIndex > 1 && api.playlist.move(0, payload.selectedIndex) === false) throw new Error('IINA could not position the current movie.');
          if (api.playlist.move(payload.selectedIndex, payload.selectedIndex - 1) === false) throw new Error('IINA could not position the current movie.');
          if (api.playlist.add([], -1) === false) throw new Error('IINA could not synchronize the playlist.');
        }
      }
      // Verify native state too; IINA's cached list can update after notifications.
      const actual = api.mpv.getNative('playlist');
      if (!Array.isArray(actual) || actual.length !== payload.entries.length ||
          actual.some((entry, index) => entry.filename !== payload.entries[index].url)) {
        throw new Error('IINA could not build the complete folder playlist. Open the movie again.');
      }
      acknowledge(true);
    } catch (error) {
      finished = true;
      pending = null;
      acknowledge(false, error && error.message ? error.message : String(error));
    }
  }

  api.event.on('mpv.file-loaded', install);
  api.global.onMessage('directory-playlist', payload => {
    if (finished) return;
    if (!payload || payload.label !== label || !Array.isArray(payload.entries) ||
        payload.entries.length < 1 || payload.entries.length > MAX_DIRECTORY_ENTRIES ||
        !Number.isSafeInteger(payload.expiresAt) ||
        !Number.isSafeInteger(payload.selectedIndex) || payload.selectedIndex < 0 ||
        payload.selectedIndex >= payload.entries.length || payload.entries.some(entry => !entry || !isHTTP(entry.url))) {
      finished = true;
      acknowledge(false, 'Invalid folder playlist data.');
      return;
    }
    pending = payload;
    install();
  });
}

module.exports = { createPlayerPlaylist };
