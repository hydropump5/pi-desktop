if (location.hash) {
  document.getElementById('reason').textContent = decodeURIComponent(location.hash.slice(1));
}
