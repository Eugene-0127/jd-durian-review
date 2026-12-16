const navigation = $('aside nav');
const navButtons = [...navigation.querySelectorAll('button[data-tab]')];
const navGlass = $('.nav-glass');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const compactLayout = matchMedia('(max-width:760px)');
let selection = navButtons.find(button => button.classList.contains('active'));
let glassAnimation;
function alignNav(animate = false) {
    const bounds = navigation.getBoundingClientRect(), old = navGlass.getBoundingClientRect();
    const fromX = old.left - bounds.left - navigation.clientLeft + navigation.scrollLeft;
    const fromY = old.top - bounds.top - navigation.clientTop + navigation.scrollTop;
    const x = selection.offsetLeft, y = selection.offsetTop;
    const width = selection.offsetWidth, height = selection.offsetHeight;
    glassAnimation?.cancel();
    const translate = (left, top, scaleX = 1, scaleY = 1) => 'translate(' + left + 'px,' + top + 'px) scale(' + scaleX + ',' + scaleY + ')';
    navGlass.style.width = width + 'px';
    navGlass.style.height = height + 'px';
    navGlass.style.transform = translate(x, y);
    if (!animate || reducedMotion.matches || !old.width || !navGlass.animate)
        return;
    const dx = x - fromX, dy = y - fromY, vertical = Math.abs(dy) > Math.abs(dx);
    const distance = vertical ? dy : dx;
    const spring = Math.sign(distance) * Math.min(7, Math.abs(distance) * .06);
    glassAnimation = navGlass.animate([
        { offset: 0, width: old.width + 'px', height: old.height + 'px', transform: translate(fromX, fromY), easing: 'cubic-bezier(.22,.74,.23,1)' },
        { offset: .36, width: width + 'px', height: height + 'px', transform: translate(fromX + dx * .68, fromY + dy * .68, vertical ? .96 : 1.19, vertical ? 1.19 : .96), easing: 'ease-out' },
        { offset: .69, transform: translate(x + (vertical ? 0 : spring), y + (vertical ? spring : 0)), easing: 'ease-in-out' },
        { offset: .86, transform: translate(x - (vertical ? 0 : spring * .24), y - (vertical ? spring * .24 : 0)) },
        { offset: 1, transform: translate(x, y) }
    ], { duration: 245 });
}
function selectPage(button) {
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
    renderParameters();
    const page = selection.dataset.tab;
    if (page === 'reviews' || page === 'products')
        loadRecords(page);
    if (page === 'tags')
        loadTags();
    alignNav(true);
    if (compactLayout.matches) {
        const start = selection.offsetLeft, end = start + selection.offsetWidth;
        if (start < navigation.scrollLeft || end > navigation.scrollLeft + navigation.clientWidth)
            navigation.scrollTo({ left: start - 10, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    }
}
selection.setAttribute('aria-current', 'page');
for (const button of navButtons)
    button.addEventListener('click', () => selectPage(button));
new ResizeObserver(() => alignNav()).observe(navigation);
window.addEventListener('resize', () => alignNav());
reducedMotion.addEventListener('change', () => alignNav());
alignNav();
document.querySelectorAll('aside nav button').forEach(b => { const label = b.textContent.trim(); b.title = label; b.setAttribute('aria-label', label); [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).forEach(n => { const span = document.createElement('span'); span.className = 'nav-text'; span.textContent = n.textContent; n.replaceWith(span); }); });
document.querySelector('aside').insertAdjacentHTML('afterbegin', '<button id="sidebar-toggle" aria-label="收起导航栏" aria-expanded="true" title="收起导航栏"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16 M15 9l-3 3 3 3"/></svg></button>');
function setSidebar(collapsed) { document.querySelector('.app').classList.toggle('nav-collapsed', collapsed); const b = document.querySelector('#sidebar-toggle'); b.setAttribute('aria-expanded', String(!collapsed)); b.setAttribute('aria-label', collapsed ? '展开导航栏' : '收起导航栏'); b.title = collapsed ? '展开导航栏' : '收起导航栏'; b.querySelector('path').setAttribute('d', collapsed ? 'M9 4v16 M12 9l3 3-3 3' : 'M9 4v16 M15 9l-3 3 3 3'); try {
    localStorage.setItem('durian-sidebar-collapsed', String(collapsed));
}
catch { } }
let sidebarCollapsed = false;
try {
    sidebarCollapsed = localStorage.getItem('durian-sidebar-collapsed') === 'true';
}
catch { }
setSidebar(sidebarCollapsed);
let litCard, lightFrame = 0;
function clearCardLight() {
    cancelAnimationFrame(lightFrame);
    lightFrame = 0;
    if (!litCard)
        return;
    litCard.removeAttribute('data-lit');
    litCard.style.removeProperty('--shine');
    litCard = null;
}
$('main').addEventListener('pointermove', event => {
    const card = event.target.closest('.panel');
    if (!card || event.pointerType === 'touch' || reducedMotion.matches) {
        clearCardLight();
        return;
    }
    if (card !== litCard) {
        clearCardLight();
        litCard = card;
    }
    cancelAnimationFrame(lightFrame);
    const { clientX, clientY } = event;
    lightFrame = requestAnimationFrame(() => {
        const bounds = card.getBoundingClientRect();
        const unit = (position, start, size) => Math.max(0, Math.min(1, (position - start) / size));
        const x = unit(clientX, bounds.left, bounds.width), y = unit(clientY, bounds.top, bounds.height);
        card.setAttribute('data-lit', '');
        for (const [prop, value] of Object.entries({ '--shine-x': (x * 100) + '%', '--shine-y': (y * 100) + '%', '--shine': '1' }))
            card.style.setProperty(prop, value);
    });
});
$('main').addEventListener('pointerout', event => {
    if (litCard?.contains(event.target) && !litCard.contains(event.relatedTarget))
        clearCardLight();
});
$('main').addEventListener('pointercancel', clearCardLight);
reducedMotion.addEventListener('change', clearCardLight);
document.querySelector('#sidebar-toggle').onclick = () => setSidebar(!document.querySelector('.app').classList.contains('nav-collapsed'));
