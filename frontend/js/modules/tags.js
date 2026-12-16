const tagQuery = { q: '', sku: '', page: 1 };
document.querySelector('#tag-table').insertAdjacentHTML('beforebegin', '<div class="toolbar"><input id="tag-search" type="search" placeholder="搜索 SKU 或标签名"><input id="tag-sku" type="search" placeholder="精确商品 SKU"><button id="tag-reset">重置</button><select id="tag-history-view" aria-label="标签查看范围"><option value="latest">最新一轮</option><option value="history">油猴历次采集</option></select></div>');
document.querySelector('#tag-table').insertAdjacentHTML('afterend', '<div id="tag-pager" class="record-pager"></div>');
async function loadTags() {
    const history = $('#tag-history-view').value === 'history';
    const r = await fetch('/api/records?' + new URLSearchParams({ kind: history ? 'tag_history' : 'tags', q: tagQuery.q, sku: tagQuery.sku, page: tagQuery.page, size: 20 })).then(x => x.json());
    if (r.error) {
        toast(r.error, true);
        return;
    }
    const rows = r.rows || [];
    if (history)
        table('#tag-table', ['采集时间', '商品 SKU', '标签', '平台显示', '本轮实读', '当时本地累计', '状态', '停止原因'], rows.map(t => [esc(fmt(t.captured_at)), esc(t.sku), esc(t.name), esc(t.display_count) || '—', t.sample_count ?? '—', t.local_count ?? '—', esc(t.status), esc(t.reason)]));
    else
        table('#tag-table', ['商品 SKU', '标签', '平台显示', '本轮关联评价', '本地累计', '状态'], rows.map(t => [esc(t.sku), esc(t.name), esc(t.display_count), t.collected, t.local_count, esc(t.status)]));
    renderPager('#tag-pager', r, tagQuery, loadTags);
}
$('#tag-history-view').onchange = () => { tagQuery.page = 1; loadTags(); };
let tagTimer;
for (const id of ['tag-search', 'tag-sku'])
    document.querySelector('#' + id).oninput = () => { clearTimeout(tagTimer); tagTimer = setTimeout(() => { tagQuery.q = document.querySelector('#tag-search').value; tagQuery.sku = document.querySelector('#tag-sku').value.trim(); tagQuery.page = 1; loadTags(); }, 250); };
document.querySelector('#tag-reset').onclick = () => { document.querySelector('#tag-search').value = ''; document.querySelector('#tag-sku').value = ''; tagQuery.q = ''; tagQuery.sku = ''; tagQuery.page = 1; loadTags(); };
