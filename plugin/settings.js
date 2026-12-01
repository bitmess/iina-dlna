const { selectLocale } = require('./i18n.js');
const DEFAULT_BROWSER_SHORTCUT = 'Shift+Meta+b';
function normalizeBrowserShortcut(value) {
  const error = () => { throw new Error('Invalid shortcut. Use Command or Control with a letter, number, or F1–F12.'); };
  if (typeof value !== 'string' || value.length > 64 || /\s/.test(value)) return error();
  const parts = value.split('+');
  const key = parts.pop();
  const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  if (!/^(?:[A-Za-z0-9]|F(?:[1-9]|1[0-2]))$/.test(key || '') || new Set(parts).size !== parts.length ||
      parts.some(part => !modifiers.includes(part)) || !parts.some(part => part === 'Meta' || part === 'Ctrl')) return error();
  return modifiers.filter(part => parts.includes(part)).concat(key.length === 1 ? key.toLowerCase() : key).join('+');
}
const LANGUAGES = ['auto', 'en', 'zh-Hans', 'zh-Hant'];
function createSettings(api) {
  function snapshot() {
    const value = api.preferences.get('language');
    const language = LANGUAGES.includes(value) ? value : 'auto';
    const configuredName = api.preferences.get('deviceName');
    const deviceName = typeof configuredName === 'string' && configuredName.trim() ? configuredName : 'IINA DLNA';
    let browserShortcut = DEFAULT_BROWSER_SHORTCUT;
    try { browserShortcut = normalizeBrowserShortcut(api.preferences.get('browserShortcut')); } catch (_) {}
    const preferred = api.utils.preferredLocalizations ? api.utils.preferredLocalizations() : ['en'];
    return { language, locale: selectLocale(language === 'auto' ? preferred : [language]), deviceName, browserShortcut };
  }
  return {
    snapshot,
    setShortcut: shortcut => {
      const value = normalizeBrowserShortcut(shortcut);
      api.preferences.set('browserShortcut', value); api.preferences.sync();
      return snapshot();
    },
    setLanguage: language => {
      if (!LANGUAGES.includes(language)) throw new Error('Invalid language selection.');
      api.preferences.set('language', language); api.preferences.sync();
      return snapshot();
    },
    save: payload => {
      const name = payload && payload.deviceName;
      if (typeof name !== 'string' || !name.trim() || name.length > 128 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Invalid device name.');
      api.preferences.set('deviceName', name.trim()); api.preferences.sync();
      return snapshot();
    }
  };
}
module.exports = { createSettings, DEFAULT_BROWSER_SHORTCUT };
