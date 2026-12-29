(function () {
  var page = globalThis;
  var choice = null;
  try {
    choice = page.localStorage.getItem('physalis:theme');
  } catch {
    choice = null;
  }
  var dark = choice === 'dark' || (choice !== 'light' && page.matchMedia('(prefers-color-scheme: dark)').matches);
  if (dark) page.document.documentElement.classList.add('dark');
  var themeColor = page.document.querySelector('meta[name="theme-color"]');
  var color = themeColor && themeColor.getAttribute(dark ? 'data-dark' : 'data-light');
  if (color) themeColor.setAttribute('content', color);
})();
