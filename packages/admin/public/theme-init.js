(() => {
  try {
    const stored = localStorage.getItem('admin.theme');
    const theme = stored === 'light' || stored === 'dark' ? stored : 'system';
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme === 'system' ? 'light dark' : theme;
  } catch {
    document.documentElement.dataset.theme = 'system';
    document.documentElement.style.colorScheme = 'light dark';
  }
})();
