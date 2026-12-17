const { ipcRenderer } = require('electron');
ipcRenderer.once('vault-secret-port', (e) => window.postMessage('vault-secret-port', '*', e.ports));
ipcRenderer.on('vault-field', (_e, m) => window.postMessage({ vaultField: m }, '*'));
window.addEventListener('message', (ev) => {
  const m = ev.data && ev.data.fieldOut;
  if (!m || typeof m.t !== 'string') return;
  ipcRenderer.send('vault-field', { t: m.t, key: m.key === 'enter' || m.key === 'escape' ? m.key : null, ok: m.ok === true, error: typeof m.error === 'string' ? m.error.slice(0, 40) : '' });
});
