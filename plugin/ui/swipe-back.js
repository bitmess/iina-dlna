// WKWebView exposes horizontal scrolling, not a reliable finger count.
(function (root) {
  function consumesHorizontalScroll(target, deltaX) {
    for (let node = target; node; node = node.parentElement || node.parentNode) {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(String(node.tagName || '').toUpperCase()) || node.isContentEditable) return true;
      if (!(node.scrollWidth > node.clientWidth + 1)) continue;
      const style = root.getComputedStyle ? root.getComputedStyle(node) : node.style || {};
      if (!['auto', 'scroll', 'overlay'].includes(style.overflowX)) continue;
      if (deltaX < 0 && node.scrollLeft > 1) return true;
      if (deltaX > 0 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1) return true;
    }
    return false;
  }
  function createSwipeBack(options) {
    const now = options.now || Date.now;
    let last = -Infinity, distance = 0, fired = false, lastTrigger = -Infinity;
    return function onWheel(event) {
      const time = now(), idle = time - last;
      last = time;
      if (idle > 300) { distance = 0; if (time - lastTrigger > 900) fired = false; }
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !options.canGoBack()) { distance = 0; return false; }
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1;
      const x = Number(event.deltaX) * scale, y = Number(event.deltaY) * scale;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x >= -1 || Math.abs(x) < Math.abs(y) * 1.5 || consumesHorizontalScroll(event.target, x)) { distance = 0; return false; }
      if (event.cancelable !== false && event.preventDefault) event.preventDefault();
      if (fired) return false;
      distance += -x;
      if (distance < 80) return false;
      distance = 0; fired = true; lastTrigger = time;
      options.onBack();
      return true;
    };
  }
  const api = { createSwipeBack };
  if (typeof module !== 'undefined') module.exports = api;
  else root.DLNASwipeBack = api;
})(typeof window !== 'undefined' ? window : this);
