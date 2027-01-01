// This page is owned by the shell. Reading local metadata never checks the network.
const byId = id => document.getElementById(id);
const info = window.desktopInfo;
if (info) {
  byId('version').textContent = info.version;
  byId('platform').textContent = info.platform;
  byId('installed').textContent = `${info.runtime ? 'Installed' : 'Development build'}: ${info.version} · ${info.platform}`;
  byId('repo').href = info.repo;
  byId('releases').href = `${info.repo}/releases/latest`;
  if (info.runtime) {
    for (const key of ['piWeb', 'piSdk', 'node']) byId(key).textContent = info.runtime[key];
    byId('bundled').hidden = false;
  } else {
    byId('version-label').textContent = 'Development build';
  }
}
const reader = byId('reader');
const filter = byId('filter');
const content = byId('document-text');
let notices;
function showDocument(id, text) {
  byId('document-title').textContent = byId(id).textContent;
  filter.hidden = id !== 'notices' || !notices;
  filter.value = '';
  content.textContent = text;
  content.scrollTop = 0;
  if (!reader.open) reader.showModal();
}
for (const id of ['license', 'credits']) {
  byId(id).addEventListener('click', () => showDocument(id, info[id]));
}
byId('notices').addEventListener('click', () => {
  if (!info.runtime) {
    showDocument('notices', 'Development build — no bundled runtime. Distribution builds include the offline notices for their packaged dependencies. See Acknowledgements and source access for the pinned versions.');
    return;
  }
  if (notices) return showDocument('notices', notices);
  showDocument('notices', 'Loading local notices…');
  window.location.href = 'settings.html?notices';
});
window.showNotices = text => {
  notices = text;
  if (reader.open && byId('document-title').textContent === byId('notices').textContent) showDocument('notices', text);
};
filter.addEventListener('input', () => {
  const query = filter.value.trim().toLowerCase();
  const matches = notices.split('\n---\n').filter(part => part.toLowerCase().includes(query));
  content.textContent = matches.join('\n---\n') || 'No matching sections.';
  content.scrollTop = 0;
});
for (const action of ['check', 'download', 'discard', 'review-restart', 'request-install']) {
  byId(action).addEventListener('click', () => {
    window.location.href = `settings.html?${action}`;
  });
}
byId('automatic').addEventListener('change', event => {
  window.location.href = event.target.checked ? 'settings.html?enable' : 'settings.html?disable';
});
window.renderUpdates = state => {
  const { available, checked, checking, error, transfer } = state;
  const downloading = transfer?.state === 'downloading';
  const verifying = transfer?.state === 'verifying';
  const ready = transfer?.state === 'ready';
  const installing = transfer?.state === 'installing';
  byId('update-recovery').hidden = !state.recovery;
  byId('update-recovery').textContent = state.recovery || '';
  byId('request-install').hidden = !ready;
  byId('request-install').disabled = !ready || !!transfer.reviewing;
  byId('download').hidden = transfer?.state !== 'available';
  byId('review-restart').hidden = !ready;
  byId('review-restart').disabled = !ready || transfer.reviewing;
  byId('later').hidden = !ready;
  byId('restart-status').hidden = !ready;
  byId('restart-status').textContent = ready ? transfer.review : '';
  byId('discard').hidden = !downloading && !ready;
  byId('discard').textContent = ready ? 'Discard download' : 'Cancel';
  byId('transfer').hidden = !transfer;
  const progress = byId('progress');
  progress.hidden = !downloading;
  if (installing) {
    byId('transfer-detail').textContent = 'Checking the release and active work before closing Pi Desktop…';
  } else if (transfer) {
    const mb = bytes => `${(bytes / 1e6).toFixed(1)} MB`;
    const size = mb(transfer.size);
    if (downloading) {
      progress.max = transfer.size;
      progress.value = transfer.received;
    }
    byId('transfer-detail').textContent = downloading
      ? `${mb(transfer.received)} of ${size} · ${Math.floor(100 * transfer.received / transfer.size)}%`
      : ready ? `${size} · Choose Later to keep the download until you quit Pi Desktop.`
      : verifying ? 'Checking the signature and version…' : `${size} · Windows installer`;
  }
  byId('check').hidden = downloading || verifying || ready || installing;
  byId('check').disabled = checking || byId('check').hidden;
  byId('check').textContent = checking ? 'Checking…' : 'Check for updates';
  byId('automatic').disabled = false;
  byId('automatic').checked = state.automatic;
  byId('save-error').hidden = !state.saveFailed;
  byId('badge').hidden = !available;
  const result = downloading ? `Downloading version ${available}…`
    : verifying ? `Verifying version ${available}…`
    : installing ? `Preparing version ${available}…`
    : ready ? `Version ${available} verified`
    : available ? `Version ${available} available` : 'No newer release found';
  const message = checking ? 'Checking for updates…' : error || (checked ? result : 'Not checked yet');
  byId('status').textContent = (state.simulated ? 'Test feed · ' : '') + message;
  byId('last').textContent = checked
    ? `Last successful check: ${new Date(checked * 1000).toLocaleString()}${available && (checking || error) ? ` · Previously found ${available}` : ''}`
    : '';
};
// Each section pairs a navigation button with a local article. The initial
// page is declared in HTML; switching pages never navigates the webview.
const sections = document.querySelectorAll('nav button[aria-controls]');
for (const button of sections) {
  button.addEventListener('click', () => {
    for (const item of sections) {
      byId(item.getAttribute('aria-controls')).hidden = item !== button;
      if (item === button) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
  });
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !reader.open) byId('done').click();
});
