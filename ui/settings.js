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
byId('check').addEventListener('click', () => {
  window.location.href = 'settings.html?check';
});
byId('automatic').addEventListener('change', event => {
  window.location.href = event.target.checked ? 'settings.html?enable' : 'settings.html?disable';
});
window.renderUpdates = state => {
  const { available, checked, checking, error } = state;
  byId('check').disabled = checking;
  byId('check').textContent = checking ? 'Checking…' : 'Check for updates';
  byId('automatic').disabled = false;
  byId('automatic').checked = state.automatic;
  byId('save-error').hidden = !state.saveFailed;
  byId('badge').hidden = !available;
  const result = available ? `Version ${available} available` : 'No newer release found';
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
