const navItems = [...document.querySelectorAll('.top-nav button[data-tab]')];
const dropdowns = [...document.querySelectorAll('.nav-dropdown')];
let selection = navItems.find(button => button.classList.contains('active'));
function setDropdownOpen(dropdown, open) {
    dropdown.classList.toggle('open', open);
    dropdown.querySelector('.nav-trigger').setAttribute('aria-expanded', String(open));
}
function closeMenus() {
    for (const dropdown of dropdowns)
        setDropdownOpen(dropdown, false);
}
function syncNavGroups() {
    for (const dropdown of dropdowns) {
        const hasActive = dropdown.querySelector('button[data-tab].active') !== null;
        dropdown.querySelector('.nav-trigger').classList.toggle('has-active', hasActive);
    }
}
function selectPage(button) {
    closeMenus();
    if (button === selection)
        return;
    selection.removeAttribute('aria-current');
    selection.classList.remove('active');
    $('#tab-' + selection.dataset.tab).classList.remove('active');
    selection = button;
    selection.classList.add('active');
    selection.setAttribute('aria-current', 'page');
    $('#tab-' + selection.dataset.tab).classList.add('active');
    $('#page-title').textContent = titles[selection.dataset.tab];
    syncNavGroups();
    syncHero();
    renderDashboardPage();
    const page = selection.dataset.tab;
    if (page === 'reviews' || page === 'products')
        loadRecords(page);
    if (page === 'tags')
        loadTags();
}
selection.setAttribute('aria-current', 'page');
for (const button of navItems)
    button.addEventListener('click', () => selectPage(button));
for (const dropdown of dropdowns)
    dropdown.querySelector('.nav-trigger').addEventListener('click', () => setDropdownOpen(dropdown, true));
document.addEventListener('pointerdown', event => {
    for (const dropdown of dropdowns)
        if (!dropdown.contains(event.target))
            setDropdownOpen(dropdown, false);
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape')
        closeMenus();
});
syncNavGroups();
for (const button of document.querySelectorAll('[data-tab-jump]'))
    button.addEventListener('click', () => document.querySelector(`.top-nav button[data-tab="${button.dataset.tabJump}"]`).click());
// Home banner: the header starts transparent over the image and fades to solid as the page scrolls.
const siteHeader = document.querySelector('.site-header');
const heroSection = document.querySelector('#hero');
// Home: transparent over the image, fading to solid as you scroll.
// Other pages: solid at the top, becoming translucent glass once scrolled.
let headerKey;
let headerFrame = null;
function syncHeader() {
    const onHero = !heroSection.hidden;
    const y = window.scrollY;
    const progress = onHero ? Math.min(1, y / 160) : (y > 24 ? 0.78 : 1);
    const key = onHero + ':' + progress.toFixed(3);
    if (key === headerKey)
        return;
    headerKey = key;
    siteHeader.style.setProperty('--bar-progress', progress.toFixed(3));
    siteHeader.classList.toggle('on-hero', onHero);
    siteHeader.classList.toggle('glass', !onHero && y > 24);
    siteHeader.classList.toggle('solid', onHero ? progress >= 0.6 : true);
}
function syncHero() {
    const onOverview = selection.dataset.tab === 'overview';
    heroSection.hidden = !onOverview;
    document.querySelector('.shell').classList.toggle('has-hero', onOverview);
    syncHeader();
}
addEventListener('scroll', () => {
    if (headerFrame === null) {
        headerFrame = requestAnimationFrame(() => {
            headerFrame = null;
            syncHeader();
        });
    }
}, { passive: true });
syncHero();
