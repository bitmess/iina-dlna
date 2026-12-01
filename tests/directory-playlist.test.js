const test = require('node:test');
const assert = require('node:assert/strict');
const { collectDirectoryPlaylist } = require('../plugin/directory-playlist.js');

function movie(id) { return { id: String(id), title: '影片 ' + id, url: 'http://nas:8200/' + id + '.mp4', isContainer: false }; }
function page(start, entries, total) { return { start, entries, numberReturned: entries.length, totalMatches: total }; }

test('collects all pages in server order and keeps siblings before and after clicked movie', async () => {
  const entries = Array.from({ length: 205 }, (_, index) => movie(index));
  const loads = [];
  const source = { location: 'http://nas', objectID: 'movies', page: page(100, entries.slice(100, 200), 205), entry: entries[150] };
  const result = await collectDirectoryPlaylist(source, async start => { loads.push(start); return page(start, entries.slice(start, start + 100), 205); });
  assert.equal(result.entries.length, 205);
  assert.equal(result.selectedIndex, 150);
  assert.equal(result.entries[149].url, 'http://nas:8200/149.mp4');
  assert.equal(result.entries[151].url, 'http://nas:8200/151.mp4');
  assert.deepEqual(loads, [0, 200]);
});

test('ignores subfolders, images and unsafe URLs while preserving duplicate media URLs with different IDs', async () => {
  const entries = [{ id: 'folder', isContainer: true }, { id: 'cover', url: null }, movie(1), { ...movie(2), url: 'file:///tmp/a' }, { ...movie(3), url: movie(1).url }];
  const result = await collectDirectoryPlaylist({ page: page(0, entries, 5), entry: entries[4] }, () => { throw new Error('No additional page required'); });
  assert.deepEqual(result.entries.map(entry => entry.id), ['1', '3']);
  assert.equal(result.selectedIndex, 1);
});

test('advances by actual number returned when a server caps page size', async () => {
  const entries = Array.from({ length: 5 }, (_, index) => movie(index));
  const offsets = [];
  const result = await collectDirectoryPlaylist({ page: page(2, entries.slice(2, 4), 5), entry: entries[3] }, async start => {
    offsets.push(start);
    return page(start, entries.slice(start, start + 2), 5);
  });
  assert.deepEqual(offsets, [0, 4]);
  assert.equal(result.selectedIndex, 3);
});

test('rejects stalled pagination and changing directories instead of creating a partial playlist', async () => {
  const source = { page: page(0, [movie(0)], 2), entry: movie(0) };
  await assert.rejects(collectDirectoryPlaylist(source, async start => page(start, [], 2)), /pagination|playlist/);
  await assert.rejects(collectDirectoryPlaylist(source, async start => page(start, [movie(1)], 3)), /changed|folder/);
});

test('rejects a clicked movie that disappeared rather than starting another file', async () => {
  await assert.rejects(collectDirectoryPlaylist({ page: page(0, [movie(0)], 1), entry: movie(1) }, async () => {}), /Refresh|movie/);
});

test('folder casting collects pages even when first page contains only subfolders', async () => {
  const { collectFolderMedia } = require('../plugin/directory-playlist.js');
  assert.equal(typeof collectFolderMedia, 'function');
  const first = page(0, [{ id: 'child', isContainer: true }], 2);
  const result = await collectFolderMedia({ page: first }, async start => page(start, [{ ...movie(1), mimeType: 'video/mp4' }], 2));
  assert.equal(result.length, 1); assert.equal(result[0].mimeType, 'video/mp4');
});
