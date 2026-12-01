// IINA waits for exec processes on one serial plugin queue. A running `serve`
// delays exit promises for unrelated helpers; their stdout hooks still arrive.
// Short commands emit exactly one newline-terminated JSON result. Consume that
// result independently, scheduling settlement back onto the JS timer queue.
function executeHelper(exec, path, args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    let buffer = '', settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error('DLNA helper request timed out.')), timeout);
    const stdout = chunk => {
      if (settled) return;
      buffer += String(chunk);
      if (buffer.length > 16 * 1024 * 1024) {
        setTimeout(() => finish(new Error('The helper returned invalid data.')), 0); return;
      }
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const line = buffer.slice(0, newline);
      setTimeout(() => {
        try {
          const data = JSON.parse(line);
          finish(null, { status: data.error ? 1 : 0, stdout: line });
        } catch (_) { finish(new Error('The helper returned invalid data.')); }
      }, 0);
    };
    try {
      Promise.resolve(exec(path, args, null, stdout, null)).then(
        result => finish(null, result), error => finish(error)
      );
    } catch (error) { finish(error); }
  });
}
module.exports = { executeHelper };
