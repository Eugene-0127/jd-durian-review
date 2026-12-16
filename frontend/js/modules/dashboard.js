function taskContext(data) {
    const active = data.runs.find(run => ['queued', 'running', 'waiting'].includes(run.status));
    const latest = data.runs.find(run => run.kind === 'crawl');
    const paused = data.runs.find(run => run.kind === 'crawl' && run.resumable !== false &&
        ['needs_attention', 'cancelled', 'failed', 'partial'].includes(run.status));
    const newest = data.runs[0];
    const browserIssue = newest?.status === 'needs_attention' && ['login', 'session'].includes(newest.kind);
    return { active, latest, paused, browserIssue, shown: active || (browserIssue ? newest : paused || newest) };
}
function paintTaskActions(data) {
    const { active, latest, paused, browserIssue } = taskContext(data);
    const signedIn = data.runs.some(run => run.kind === 'login' && run.status === 'done') || Boolean(latest);
    const action = active ? 'stop' : browserIssue ? 'login' : paused ? 'resume' : signedIn ? 'start' : 'login';
    for (const button of document.querySelectorAll('.command [data-action]')) {
        const name = button.dataset.action;
        button.classList.toggle('primary', name === action && !active);
        button.hidden = name === 'stop' && !active;
        button.disabled = Boolean(button.dataset.submitting) || Boolean(active && name !== 'stop') || (name === 'resume' && !paused);
    }
}
function render(s) {
    state = s;
    token = s.token;
    if (!hydrated)
        hydrate(s.settings);
    $('#connection').textContent = '本地服务已连接';
    $('#connection').className = 'badge';
    const format = value => new Intl.NumberFormat('zh-CN').format(value);
    for (const [id, key] of [['products', 'products'], ['reviews', 'reviews'], ['snapshots', 'snapshots']])
        $('#stat-' + id).textContent = format(s.counts[key]);
    const { latest, shown } = taskContext(s);
    $('#stat-new').textContent = format((shown?.kind === 'crawl' ? shown : latest)?.new_reviews || 0);
    const alert = shown && ['waiting', 'needs_attention'].includes(shown.status);
    const type = { login: '登录', session: '导入会话', import: '导入', crawl: '采集' };
    $('#run-status').textContent = shown ? (statuses[shown.status] || shown.status) : '尚未采集';
    $('#run-message').textContent = shown ? '任务 #' + (shown.id - (s.task_number_base || 0)) + ' · ' + (type[shown.kind] || '采集') +
        (alert ? '' : ' · ' + runSummary(shown.message)) : '请先连接京东浏览器登录。';
    $('#attention').hidden = !alert;
    $('#attention').textContent = alert ? shown.message : '';
    paintTaskActions(s);
}
async function refresh() {
    try {
        const r = await fetch('/api/state?view=dashboard');
        if (!r.ok)
            throw Error('连接失败');
        const data = await r.json();
        render(data);
        renderOverview(data);
        renderParameters();
    }
    catch (e) {
        $('#connection').textContent = '服务未连接';
        $('#connection').className = 'badge error';
    }
}
$('#tab-products').insertAdjacentHTML('beforeend', '<div class="panel"><h2>商品详情参数</h2><div id="parameter-table"></div></div>');
$('#tab-tags').insertAdjacentHTML('beforeend', '<div class="panel"><h2>评价标签统计</h2><div id="tag-table"></div></div>');
function renderParameters() {
    if (!state || selection.dataset.tab !== 'products')
        return;
    table('#parameter-table', ['SKU', '参数', '页面值'], state.products.flatMap(p => Object.entries(JSON.parse(p.detail || '{}').attributes || {}).map(([k, v]) => [esc(p.sku), esc(k), esc(v)])));
}
function renderOverview(s) { document.querySelector('#featured-products').innerHTML = s.products.slice(0, 3).map(p => `<div class="product-row"><div><div class="sku">SKU ${esc(p.sku)}</div><div class="title">${esc(p.title || p.sku)}</div><div class="product-meta"><span>${esc(p.shop || '店铺未取得')}</span><span>${esc(p.review_count)} 条本地评价</span></div></div><div class="price">${esc(listingFields(p).price) || '—'}</div></div>`).join('') || '<div class="empty">开始采集后，商品会出现在这里。</div>'; const latest = s.tags?.filter(t => t.run_id === s.tags[0]?.run_id) || []; document.querySelector('#tag-digest').innerHTML = latest.filter(t => t.collected > 0 && t.name !== '全部').sort((a, b) => (a.name === '差评' ? -1 : b.name === '差评' ? 1 : b.collected - a.collected)).slice(0, 5).map(t => `<div class="digest-item"><b>${esc(t.name)}</b><span>本地 ${t.collected} <small>· 平台 ${esc(t.display_count)}</small></span></div>`).join('') || '<p class="quiet">最近一轮没有标签结果。</p>'; }
document.querySelector('#export-shortcut').onclick = () => document.querySelector('[data-tab=data]').click();
document.querySelector('#clock').textContent = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(new Date());
document.querySelectorAll('#parameter-table,#tag-table').forEach(e => e.classList.add('table-wrap'));
