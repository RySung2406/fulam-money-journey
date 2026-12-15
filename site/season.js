'use strict';
// December (Hong Kong time) Christmas touches for the public website.
// Loaded in <head> without defer so the attribute is set before the page paints.
// ?theme=default turns it off for this visit, ?theme=christmas previews it in any month,
// and the footer button remembers "off" for the rest of this December only.
(function () {
  var root = document.documentElement;
  var parts = {};
  try {
    new Intl.DateTimeFormat('en', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: 'numeric' })
      .formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
  } catch (e) { parts = { year: String(new Date().getFullYear()), month: String(new Date().getMonth() + 1) }; }
  var december = parts.month === '12';
  var key = 'fulam-christmas-' + parts.year;
  var param = null;
  try { param = new URLSearchParams(location.search).get('theme'); } catch (e) {}
  var off = false;
  try { off = localStorage.getItem(key) === 'off'; } catch (e) {}
  var on = param === 'christmas' || (param !== 'default' && december && !off);

  function apply(state) {
    if (state) root.setAttribute('data-season', 'christmas'); else root.removeAttribute('data-season');
  }
  if (december || param === 'christmas') root.setAttribute('data-season-available', '');
  apply(on);

  document.addEventListener('click', function (event) {
    var button = event.target.closest && event.target.closest('[data-season-toggle]');
    if (!button) return;
    var turnOn = button.getAttribute('data-season-toggle') === 'on';
    try { if (turnOn) localStorage.removeItem(key); else localStorage.setItem(key, 'off'); } catch (e) {}
    apply(turnOn);
  });
})();
