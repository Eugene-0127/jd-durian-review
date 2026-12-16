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
// Three-step flow: 登录 → 采集 → 完成. Tone: idle | busy | warn | done.
function paintStepper(data) {
    const { active, latest, paused, browserIssue } = taskContext(data);
    const signedIn = data.runs.some(run => run.kind === 'login' && run.status === 'done') || Boolean(latest);
    let step = signedIn ? 2 : 1, tone = 'idle';
    if (active) {
        step = ['login', 'session'].includes(active.kind) ? 1 : 2;
        tone = ['waiting', 'needs_attention'].includes(active.status) ? 'warn' : 'busy';
    }
    else if (browserIssue) {
        step = 1;
        tone = 'warn';
    }
    else if (paused) {
        step = 2;
        tone = 'warn';
    }
    else if (latest && ['done', 'partial'].includes(latest.status)) {
        step = 3;
        tone = 'done';
    }
    for (const item of document.querySelectorAll('#stepper li')) {
        const n = Number(item.dataset.step);
        item.classList.toggle('done', n < step || (tone === 'done' && n === step));
        item.classList.toggle('current', n === step && tone !== 'done');
        if (n === step)
            item.setAttribute('aria-current', 'step');
        else
            item.removeAttribute('aria-current');
    }
    $('#progress').dataset.tone = tone;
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
    paintStepper(s);
}
let dashboardRequest;
let dashboardViewKey;
let overviewContentKey;
let parameterContentKey;
async function refresh(force = true) {
    if (dashboardRequest) {
        await dashboardRequest;
        if (force)
            return refresh();
        return;
    }
    dashboardRequest = refreshDashboard();
    try {
        await dashboardRequest;
    }
    finally {
        dashboardRequest = null;
    }
}
async function refreshDashboard() {
    try {
        const r = await fetch('/api/state?view=dashboard');
        if (!r.ok)
            throw Error('连接失败');
        const data = await r.json();
        const viewKey = JSON.stringify([data.token, data.counts, data.runs, data.task_number_base]);
        state = data;
        if (viewKey !== dashboardViewKey || $('#connection').classList.contains('error')) {
            render(data);
            dashboardViewKey = viewKey;
        }
        renderDashboardPage();
    }
    catch (e) {
        $('#connection').textContent = '服务未连接';
        $('#connection').className = 'badge error';
    }
}
$('#tab-products').insertAdjacentHTML('beforeend', '<div class="panel"><h2>商品详情参数</h2><div id="parameter-table"></div></div>');
$('#tab-tags').insertAdjacentHTML('beforeend', '<div class="panel"><h2>评价标签统计</h2><div id="tag-table"></div></div>');
function renderDashboardPage() {
    if (!state)
        return;
    if (selection.dataset.tab === 'overview') {
        const key = JSON.stringify([state.products, state.tags]);
        if (key !== overviewContentKey) {
            renderOverview(state);
            overviewContentKey = key;
        }
        loadOverviewCharts();
    }
    renderParameters();
}
function renderParameters() {
    if (!state || selection.dataset.tab !== 'products')
        return;
    const key = JSON.stringify(state.products.map(p => [p.sku, p.detail]));
    if (key === parameterContentKey)
        return;
    table('#parameter-table', ['SKU', '参数', '页面值'], state.products.flatMap(p => Object.entries(JSON.parse(p.detail || '{}').attributes || {}).map(([k, v]) => [esc(p.sku), esc(k), esc(v)])));
    parameterContentKey = key;
}
function renderOverview(s) {
    document.querySelector('#featured-products').innerHTML = s.products.map(p => `<div class="product-row"><div><div class="sku">SKU ${esc(p.sku)}</div><div class="title">${esc(p.title || p.sku)}</div><div class="product-meta"><span>${esc(p.shop || '店铺未取得')}</span><span>${esc(p.review_count)} 条本地评价</span></div></div><div class="price">${esc(listingFields(p).price) || '—'}</div></div>`).join('') ||
        '<div class="empty"><p>还没有监测的商品</p><span>在「采集设置」中填写关键词或商品链接，然后点击「开始采集」。</span></div>';
    const latest = s.tags?.filter(t => t.run_id === s.tags[0]?.run_id) || [];
    const digest = latest.sort((a, b) => b.collected - a.collected || a.name.localeCompare(b.name, 'zh-CN'));
    document.querySelector('#tag-digest').innerHTML = digest.map(t => `<div class="digest-item">
        <div><b class="digest-label">${esc(t.name)}</b>${!t.collected && t.status ? `<small class="digest-status">${esc(t.status)}</small>` : ''}</div>
        <dl class="digest-counts">
            <div><dt>本地已采集</dt><dd>${numberFormat.format(t.collected)}</dd></div>
            <div><dt>平台显示</dt><dd>${esc(t.display_count || '—')}</dd></div>
        </dl>
    </div>`).join('') ||
        '<div class="empty"><p>暂无标签结果</p><span>采集完成后，这里会按评价分类显示各标签的数量。</span></div>';
}
document.querySelector('#export-shortcut').onclick = () => document.querySelector('[data-tab=data]').click();
document.querySelectorAll('#parameter-table,#tag-table').forEach(e => e.classList.add('table-wrap'));
