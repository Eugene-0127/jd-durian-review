// Header search: looks in monitored products and reviews at once; a result jumps to its page with the filter applied.
const globalSearch = $('#global-search');
const globalResults = $('#global-results');
let globalSeq = 0, globalTimer;
function hideGlobalResults() {
    globalResults.hidden = true;
    globalSearch.setAttribute('aria-expanded', 'false');
}
function openRecordSearch(kind, q) {
    Object.assign(recordState[kind], { q, page: 1 });
    $(kind === 'products' ? '#product-search' : '#review-search').value = q;
    const tab = document.querySelector(`[data-tab="${kind}"]`);
    if (selection === tab)
        loadRecords(kind);
    else
        tab.click();
}
function resultGroup(title, total, rows, renderRow) {
    return `<div class="search-group"><div class="search-group-title">${title}<span>${total} 条</span></div>` +
        (rows.length ? rows.map(renderRow).join('') : '<div class="search-empty">没有匹配的结果</div>') + '</div>';
}
async function runGlobalSearch(q) {
    const seq = ++globalSeq;
    const [products, reviews] = await Promise.all([
        fetchRecords({ kind: 'products', q, size: 5 }),
        fetchRecords({ kind: 'reviews', q, size: 5 })
    ]);
    if (seq !== globalSeq)
        return;
    globalResults.innerHTML =
        resultGroup('商品', products.total, products.rows, r => `<button type="button" class="search-item" data-kind="products" data-q="${esc(r.sku)}">
            <b>${esc(r.title || r.sku)}</b><span>SKU ${esc(r.sku)} · ${esc(listingFields(r).price || '价格未采集')}</span></button>`) +
        resultGroup('评价', reviews.total, reviews.rows, r => `<button type="button" class="search-item" data-kind="reviews" data-q="${esc(r.sku)}">
            <b>${r.rating == null ? '评分未知' : r.rating + ' 星'} · ${esc(r.sku)}</b><span>${esc((r.content || '（无正文）').slice(0, 60))}</span></button>`);
    globalResults.hidden = false;
    globalSearch.setAttribute('aria-expanded', 'true');
}
globalSearch.setAttribute('aria-expanded', 'false');
globalSearch.addEventListener('input', () => {
    clearTimeout(globalTimer);
    const q = globalSearch.value.trim();
    if (!q) {
        hideGlobalResults();
        return;
    }
    globalTimer = setTimeout(() => runGlobalSearch(q).catch(error => {
        globalResults.innerHTML = `<div class="search-empty">${esc(error.message)}</div>`;
        globalResults.hidden = false;
    }), 250);
});
globalSearch.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        hideGlobalResults();
        globalSearch.blur();
    }
    if (event.key === 'Enter') {
        event.preventDefault();
        globalResults.querySelector('.search-item')?.click();
    }
});
globalResults.addEventListener('click', event => {
    const item = event.target.closest('.search-item');
    if (!item)
        return;
    openRecordSearch(item.dataset.kind, item.dataset.q);
    hideGlobalResults();
    globalSearch.value = '';
});
document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.header-search'))
        hideGlobalResults();
});
