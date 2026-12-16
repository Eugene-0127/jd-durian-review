// Light / dark theme. The saved choice is applied early in <head> (see index.html) to avoid a flash.
const themeToggle = $('#theme-toggle');
function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    themeToggle.setAttribute('aria-pressed', String(theme === 'dark'));
    themeToggle.title = theme === 'dark' ? '切换为浅色模式' : '切换为深色模式';
    themeToggle.setAttribute('aria-label', themeToggle.title);
    try {
        localStorage.setItem('durian-theme', theme);
    }
    catch { }
}
themeToggle.onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
