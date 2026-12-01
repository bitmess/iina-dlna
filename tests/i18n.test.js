const test = require('node:test');
const assert = require('node:assert/strict');
const { selectLocale, createTranslator, catalogs } = require('../plugin/i18n.js');

test('resolves language scripts and regions using preferred-language order', () => {
  for (const [input, expected] of [
    [['en-GB'], 'en'], [['zh-CN'], 'zh-Hans'], [['zh_SG'], 'zh-Hans'],
    [['zh-TW'], 'zh-Hant'], [['zh-HK'], 'zh-Hant'], [['zh-MO'], 'zh-Hant'],
    [['zh-Hans-TW'], 'zh-Hans'], [['zh-Hant-CN'], 'zh-Hant'],
    [['fr-FR', 'zh-TW', 'en'], 'zh-Hant'], [['de', 'ja'], 'en'], [[], 'en']
  ]) assert.equal(selectLocale(input), expected);
});

test('interpolates complete messages and preserves server-provided content as data', () => {
  const en = createTranslator(['en']).t;
  const hant = createTranslator(['zh-Hant']).t;
  assert.equal(en('Found {count} servers. Select one from the sidebar.', { count: 2 }), 'Found 2 servers. Select one from the sidebar.');
  assert.equal(hant('Servers'), '伺服器');
  const title = '电影 `${globalThis.injected = 1}`';
  assert.equal(en('Open folder: {title}', { title }), 'Open folder: ' + title);
  assert.equal(en('Unknown server diagnostic'), 'Unknown server diagnostic');
});

test('all supported catalogs have matching entries and interpolation placeholders', () => {
  const keys = Object.keys(catalogs.en).sort();
  const placeholders = value => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const locale of ['zh-Hans', 'zh-Hant']) {
    assert.deepEqual(Object.keys(catalogs[locale]).sort(), keys);
    for (const key of keys) {
      assert.ok(catalogs[locale][key].trim(), key);
      assert.deepEqual(placeholders(catalogs[locale][key]), placeholders(catalogs.en[key]), key);
    }
  }
});
