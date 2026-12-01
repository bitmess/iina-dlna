const MAX_DIRECTORY_ENTRIES = 10000;

function isHTTP(value) {
  return typeof value === 'string' && /^https?:\/\/[^\s/@?#]+(?:[/?][^\s#]*)?$/i.test(value);
}

async function collectFolderMedia(source, loadPage) {
  const total = source.page.totalMatches;
  if (!Number.isSafeInteger(total) || total < 1 || total > MAX_DIRECTORY_ENTRIES) {
    throw new Error('The folder is empty or contains more than 10000 entries. Cannot create a playlist.');
  }
  const deadline = Date.now() + 90000;
  const entries = [];
  let start = 0;
  while (start < total) {
    if (Date.now() > deadline) throw new Error('Reading the folder playlist timed out. Try again later.');
    const page = source.page.start === start ? source.page : await loadPage(start);
    if (page.totalMatches !== total) throw new Error('The folder has changed. Refresh it and try again.');
    if (page.start !== start || !Array.isArray(page.entries) ||
        !Number.isSafeInteger(page.numberReturned) || page.numberReturned <= 0 ||
        page.numberReturned !== page.entries.length || start + page.numberReturned > total) {
      throw new Error('Invalid server pagination. Cannot create a complete playlist.');
    }
    page.entries.forEach(entry => {
      if (!entry.isContainer && isHTTP(entry.url)) {
        entries.push(Object.assign({ id: entry.id, title: entry.title, url: entry.url }, entry.mimeType ? { mimeType: entry.mimeType } : {}));
      }
    });
    start += page.numberReturned;
  }
  if (!entries.length) throw new Error('The folder contains no playable media.');
  return entries;
}

async function collectDirectoryPlaylist(source, loadPage) {
  const entries = await collectFolderMedia(source, loadPage);
  const selectedIndex = entries.findIndex(entry => entry.id === source.entry.id && entry.url === source.entry.url);
  if (selectedIndex === -1) throw new Error('The movie was removed or its URL changed. Refresh the folder and try again.');
  return { entries, selectedIndex };
}

module.exports = { collectDirectoryPlaylist, collectFolderMedia, isHTTP, MAX_DIRECTORY_ENTRIES };
