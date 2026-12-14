(function () {
  try {
    var saved = localStorage.getItem('chronobingo_theme_override');
    var prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = saved === 'dark' || (saved !== 'light' && prefersDark);
    var bg = isDark ? '#0D0A1C' : '#F7F3FB';
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.backgroundColor = bg;
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    var meta = document.getElementById('theme-color-meta');
    if (meta) meta.setAttribute('content', bg);
  } catch (e) {}
})();
