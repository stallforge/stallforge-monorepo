(() => {
  // React's browser ESM build still reads process.env.NODE_ENV. Provide a tiny stand-in
  // before any module runs so the vendor chunk does not throw ReferenceError.
  const root = globalThis;
  if (typeof root.process === 'undefined') {
    root.process = { env: { NODE_ENV: 'production' } };
  } else if (root.process.env == null) {
    root.process.env = { NODE_ENV: 'production' };
  } else if (root.process.env.NODE_ENV == null) {
    root.process.env.NODE_ENV = 'production';
  }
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
