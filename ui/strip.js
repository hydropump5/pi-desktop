window.updateBadge = available => {
  const gear = document.querySelector('a');
  gear.querySelector('span').hidden = !available;
  gear.title = available ? 'Pi Desktop Settings · Update available' : 'Pi Desktop Settings';
  gear.setAttribute('aria-label', gear.title);
};
