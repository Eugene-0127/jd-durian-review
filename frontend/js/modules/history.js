const historyQuery = { q: '', start: '', end: '', page: 1 };
document.querySelector('#snapshots-table').insertAdjacentHTML('beforebegin', `<form id="history-filters" class="history-filters"><label class="field history-keyword">关键词<input id="history-search" type="search" placeholder="搜索 SKU、规格或商品标题"></label><label class="field">采集开始时间<input id="history-start" type="datetime-local" step="1"></label><label class="field">采集结束时间<input id="history-end" type="datetime-local" step="1"></label><div class="row"><button class="primary" type="submit">查询</button><button id="history-reset" type="button">重置</button></div></form>`);
document.querySelector('#snapshots-table').insertAdjacentHTML('afterend', '<div id="history-pager" class="record-pager"></div>');
let historyRequest = 0;
let historyPending = false;
let historyResultKey;
async function loadHistory() {
    const request = ++historyRequest;
    const params = { kind: 'snapshots', size: 20, ...historyQuery };
    for (const key of ['start', 'end'])
        if (params[key])
            params[key] = new Date(params[key]).toISOString();
    historyPending = true;
    setBusy('#snapshots-table', true);
    try {
        const response = await fetch('/api/records?' + new URLSearchParams(params));
        const result = await response.json();
        if (request !== historyRequest)
            return;
        if (!response.ok || result.error)
            throw Error(result.error || '价格历史查询失败');
        const key = JSON.stringify([params, result]);
        if (key === historyResultKey)
            return;
        table('#snapshots-table', ['采集时间', 'SKU', '标题', '规格', '页面价格', '地区 / 口径'], result.rows.map(r => {
            const { price, variant } = listingFields(r);
            return [fmt(r.captured_at), esc(r.sku), esc(r.title), esc(variant) || '未采集到规格', esc(price) || '未采集到价格', esc(r.region_note)];
        }), [4]);
        if (!result.total)
            document.querySelector('#snapshots-table .empty').textContent = '没有符合条件的价格记录，请调整查询条件。';
        renderPager('#history-pager', result, historyQuery, loadHistory);
        historyResultKey = key;
    }
    catch (error) {
        if (request === historyRequest)
            toast(error.message, true);
    }
    finally {
        if (request === historyRequest) {
            historyPending = false;
            setBusy('#snapshots-table', false);
        }
    }
}
document.querySelector('#history-filters').onsubmit = e => {
    e.preventDefault();
    const start = document.querySelector('#history-start').value, end = document.querySelector('#history-end').value;
    if (start && end && new Date(start) > new Date(end)) {
        toast('开始时间不能晚于结束时间', true);
        return;
    }
    Object.assign(historyQuery, { q: document.querySelector('#history-search').value.trim(), start, end, page: 1 });
    loadHistory();
};
document.querySelector('#history-reset').onclick = () => { document.querySelector('#history-filters').reset(); Object.assign(historyQuery, { q: '', start: '', end: '', page: 1 }); loadHistory(); };
document.querySelector('[data-tab=history]').addEventListener('click', () => loadHistory());
setInterval(() => { if (!document.hidden && !historyPending && selection.dataset.tab === 'history')
    loadHistory(); }, 15000);
