// Overview charts: price trend (pick up to three monitored products to compare) and rating distribution.
// Data comes from the existing /api/records endpoint, so no backend change is needed.
const chartTip = document.createElement('div');
chartTip.className = 'chart-tip';
chartTip.hidden = true;
document.body.append(chartTip);
function showChartTip(event, html) {
    chartTip.innerHTML = html;
    chartTip.hidden = false;
    const left = Math.min(event.clientX + 14, innerWidth - chartTip.offsetWidth - 8);
    const top = Math.min(event.clientY + 14, innerHeight - chartTip.offsetHeight - 8);
    chartTip.style.left = left + 'px';
    chartTip.style.top = top + 'px';
}
function hideChartTip() {
    chartTip.hidden = true;
}
const SERIES_LIMIT = 3;
const overviewState = { loadedAt: 0, token: 0, priceToken: 0, selected: null };
const RATINGS = [5, 4, 3, 2, 1];
const numberFormat = new Intl.NumberFormat('zh-CN');
function parsePrice(text) {
    const match = String(text ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : null;
}
async function fetchRecords(params) {
    const response = await fetch('/api/records?' + new URLSearchParams(params));
    const result = await response.json();
    if (!response.ok || result.error)
        throw Error(result.error || '图表数据读取失败');
    return result;
}
// Round tick values to 1/2/2.5/5 x 10^n so the axis reads cleanly.
function niceTicks(min, max, count = 4) {
    const span = max - min || Math.max(Math.abs(max), 1);
    const raw = span / count;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= raw);
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step)
        ticks.push(Number(v.toFixed(6)));
    return { ticks, lo: ticks[0], hi: ticks[ticks.length - 1] };
}
function formatDay(time) {
    const d = new Date(time);
    return (d.getMonth() + 1) + '/' + d.getDate();
}
// Generic ranked bar list: one hue, 4px rounded data-end, value and share at the tip.
// Hover and keyboard focus both show the same tooltip.
function renderBarList(box, items, emptyText) {
    const total = items.reduce((sum, item) => sum + item.value, 0);
    box.onpointerover = null;
    box.onpointerleave = null;
    box.onfocusin = null;
    box.onfocusout = null;
    if (!total) {
        box.innerHTML = `<div class="chart-empty">${esc(emptyText)}</div>`;
        return;
    }
    const max = Math.max(...items.map(item => item.value));
    box.innerHTML = `<div class="bar-list">${items.map(item => {
        const share = Math.round(item.value / total * 100);
        const tip = `${item.label}：${numberFormat.format(item.value)} 条（${share}%）`;
        return `<div class="bar-row" tabindex="0" data-tip="${esc(tip)}">
            <span class="bar-label">${esc(item.label)}</span>
            <span class="bar-track"><i style="width:${(item.value / max * 100).toFixed(1)}%"></i></span>
            <span class="bar-value">${numberFormat.format(item.value)}<small>${share}%</small></span>
        </div>`;
    }).join('')}</div>`;
    box.onpointerover = event => {
        const row = event.target.closest('.bar-row');
        if (row)
            showChartTip(event, `<span>${row.dataset.tip}</span>`);
    };
    box.onpointerleave = hideChartTip;
    box.onfocusin = event => {
        const row = event.target.closest('.bar-row');
        if (!row)
            return;
        const rect = row.getBoundingClientRect();
        showChartTip({ clientX: rect.left + rect.width / 2, clientY: rect.top }, `<span>${row.dataset.tip}</span>`);
    };
    box.onfocusout = hideChartTip;
}

// ----- Price trend: product picker, legend, multi-line chart -----
function pickerProducts() {
    return state?.products || [];
}
function productLabel(product) {
    const title = (product.title || '').trim();
    return (title.length > 14 ? title.slice(0, 14) + '…' : title) || product.sku;
}
// Keep the selection to monitored products; default to the newest one.
function currentSelection() {
    const valid = new Set(pickerProducts().map(p => p.sku));
    if (overviewState.selected === null) {
        const first = pickerProducts()[0];
        overviewState.selected = first ? [first.sku] : [];
    }
    overviewState.selected = overviewState.selected.filter(sku => valid.has(sku)).slice(0, SERIES_LIMIT);
    return overviewState.selected;
}
function renderPriceControls() {
    const box = $('#price-controls');
    const list = pickerProducts();
    const selected = currentSelection();
    const key = JSON.stringify([list.map(p => [p.sku, p.shop, p.title]), selected]);
    if (box.dataset.rendered === key)
        return;
    box.dataset.rendered = key;
    if (!list.length) {
        box.innerHTML = '';
        return;
    }

    const shops = new Map();
    for (const product of list) {
        const shop = (product.shop || '').trim();
        if (!shops.has(shop))
            shops.set(shop, []);
        shops.get(shop).push(product);
    }

    const wasOpen = box.querySelector('.price-picker')?.open;
    const scrollTop = box.querySelector('.price-picker-menu')?.scrollTop ?? 0;
    const previousShops = new Map([...box.querySelectorAll('.price-shop')].map(group => [group.dataset.shop, group.open]));
    const focused = box.contains(document.activeElement) ? document.activeElement : null;
    const full = selected.length >= SERIES_LIMIT;
    box.innerHTML = `<details class="price-picker"${wasOpen ? ' open' : ''}>
        <summary>选择商品 <small>已选 ${selected.length}/${SERIES_LIMIT}</small></summary>
        <div class="price-picker-menu">
            ${[...shops].map(([shop, products]) => {
                const count = products.filter(p => selected.includes(p.sku)).length;
                const open = previousShops.get(shop) ?? count > 0;
                return `<details class="price-shop" data-shop="${esc(shop)}"${open ? ' open' : ''}>
                    <summary><span>${esc(shop || '店铺未取得')}</span><small>${products.length} 件${count ? ` · 已选 ${count}` : ''}</small></summary>
                    <div class="price-shop-products">${products.map(p => {
                        const on = selected.includes(p.sku);
                        const disabled = !on && full;
                        return `<label class="pick${on ? ' is-on' : ''}${disabled ? ' is-disabled' : ''}">
                            <input type="checkbox" value="${esc(p.sku)}"${on ? ' checked' : ''}${disabled ? ' disabled' : ''}>
                            <span>${esc((p.title || '').trim() || p.sku)}</span><small>${esc(p.sku)}</small></label>`;
                    }).join('')}</div>
                </details>`;
            }).join('')}
        </div>
    </details>`;

    box.querySelector('.price-picker-menu').scrollTop = scrollTop;

    if (focused?.matches('input')) {
        [...box.querySelectorAll('input')].find(input => input.value === focused.value)?.focus({ preventScroll: true });
    } else if (focused?.matches('summary')) {
        const shop = focused.closest('.price-shop');
        const group = shop
            ? [...box.querySelectorAll('.price-shop')].find(group => group.dataset.shop === shop.dataset.shop)
            : box.querySelector('.price-picker');
        group?.querySelector('summary').focus({ preventScroll: true });
    }
}
function renderPriceChart(series) {
    const box = $('#price-chart');
    const legend = $('#price-legend');
    const drawable = series.filter(s => s.points.length > 0);
    legend.innerHTML = series.map(s => `<span class="legend-item"><i class="swatch cat-${s.index + 1}"></i>${esc(s.name)}</span>`).join('');
    if (!series.length) {
        box.innerHTML = '<div class="chart-empty">请在上方选择要查看的商品</div>';
        return;
    }
    if (!drawable.length) {
        box.innerHTML = '<div class="chart-empty">所选商品还没有价格记录，采集到页面价格后显示走势</div>';
        return;
    }
    const W = 640, H = 250, pad = { l: 52, r: 96, t: 14, b: 30 };
    const allPoints = drawable.flatMap(s => s.points);
    const t0 = Math.min(...allPoints.map(p => p.t)), t1 = Math.max(...allPoints.map(p => p.t));
    const { ticks, lo, hi } = niceTicks(Math.min(...allPoints.map(p => p.v)), Math.max(...allPoints.map(p => p.v)));
    const x = t => pad.l + (t1 === t0 ? 0.5 : (t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
    const y = v => pad.t + (1 - (hi === lo ? 0.5 : (v - lo) / (hi - lo))) * (H - pad.t - pad.b);
    const grid = ticks.map(v => `<line class="chart-grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>` +
        `<text class="chart-axis" x="${pad.l - 10}" y="${y(v) + 4}" text-anchor="end">¥${v}</text>`).join('');
    const single = drawable.length === 1;
    const lines = drawable.map(s => {
        const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
        const area = single && s.points.length > 1
            ? `<path class="chart-area cat-${s.index + 1}" d="${d} L${x(s.points.at(-1).t).toFixed(1)},${y(lo).toFixed(1)} L${x(s.points[0].t).toFixed(1)},${y(lo).toFixed(1)} Z"/>`
            : '';
        return area + (s.points.length > 1 ? `<path class="chart-line cat-${s.index + 1}" d="${d}"/>` : '');
    }).join('');
    // End labels: value at each series' last point, nudged apart so they never overlap.
    const ends = drawable.map(s => {
        const last = s.points.at(-1);
        return { s, ex: x(last.t), ey: y(last.v), label: `¥${last.v}` };
    }).sort((a, b) => a.ey - b.ey);
    for (let i = 1; i < ends.length; i++)
        if (ends[i].ey - ends[i - 1].ey < 16)
            ends[i].ey = ends[i - 1].ey + 16;
    const endDots = ends.map(e => `<circle class="chart-end cat-${e.s.index + 1}" r="4" cx="${e.ex}" cy="${e.s.points.length ? y(e.s.points.at(-1).v) : e.ey}"/>`).join('');
    const endLabels = ends.map(e => {
        const labelX = e.ex + 10;
        return `<text class="chart-end-label" x="${labelX}" y="${e.ey + 4}">¥${e.s.points.at(-1).v}</text>`;
    }).join('');
    box.innerHTML = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="价格走势">
      ${grid}
      <text class="chart-axis" x="${pad.l}" y="${H - 8}">${formatDay(t0)}</text>
      <text class="chart-axis" x="${W - pad.r}" y="${H - 8}" text-anchor="end">${formatDay(t1)}</text>
      ${lines}
      <line class="chart-cross" x1="0" x2="0" y1="${pad.t}" y2="${H - pad.b}" style="visibility:hidden"/>
      <g class="chart-hover-dots"></g>
      ${endDots}
      ${endLabels}
      <rect class="chart-hit" x="${pad.l}" y="${pad.t}" width="${W - pad.l - pad.r}" height="${H - pad.t - pad.b}"/>
    </svg>`;
    const svg = box.querySelector('svg');
    const cross = svg.querySelector('.chart-cross');
    const hoverDots = svg.querySelector('.chart-hover-dots');
    // All sample times across the drawable series, to snap the crosshair to the nearest one.
    const times = [...new Set(allPoints.map(p => p.t))].sort((a, b) => a - b);
    function nearestPoint(points, t) {
        let best = points[0];
        for (const p of points)
            if (Math.abs(p.t - t) < Math.abs(best.t - t))
                best = p;
        return best;
    }
    svg.addEventListener('pointermove', event => {
        const rect = svg.getBoundingClientRect();
        const mouseX = (event.clientX - rect.left) / rect.width * W;
        const timeAt = mouseX; // snap in pixel space
        let snap = times[0];
        for (const t of times)
            if (Math.abs(x(t) - timeAt) < Math.abs(x(snap) - timeAt))
                snap = t;
        cross.setAttribute('x1', x(snap));
        cross.setAttribute('x2', x(snap));
        cross.style.visibility = 'visible';
        const rows = drawable.map(s => {
            const p = nearestPoint(s.points, snap);
            return { s, p };
        });
        hoverDots.innerHTML = rows.map(({ s, p }) => `<circle class="chart-dot cat-${s.index + 1}" r="5" cx="${x(p.t)}" cy="${y(p.v)}"/>`).join('');
        const when = new Date(snap).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        showChartTip(event, `<span>${when}</span>` + rows.map(({ s, p }) =>
            `<b class="tip-row"><i class="swatch cat-${s.index + 1}"></i>${esc(s.name)} ¥${p.v}</b>`).join(''));
    });
    svg.addEventListener('pointerleave', () => {
        cross.style.visibility = 'hidden';
        hoverDots.innerHTML = '';
        hideChartTip();
    });
}
// Load snapshots for the selected products and redraw the price chart.
async function loadPriceSeries() {
    if (!state?.products)
        return;
    renderPriceControls();
    const request = ++overviewState.priceToken;
    const selected = currentSelection();
    $('#price-title').textContent = selected.length > 1 ? `价格走势 · 比较 ${selected.length} 个商品` : '价格走势';
    if (!selected.length) {
        renderPriceChart([]);
        return;
    }
    try {
        const results = await Promise.all(selected.map(sku => fetchRecords({ kind: 'snapshots', q: sku, size: 100 })));
        if (request !== overviewState.priceToken)
            return;
        const series = selected.map((sku, index) => {
            const product = state.products.find(p => p.sku === sku);
            const points = results[index].rows
                .filter(row => row.sku === sku)
                .map(row => ({ t: new Date(row.captured_at).getTime(), v: parsePrice(listingFields(row).price) }))
                .filter(p => Number.isFinite(p.t) && p.v != null)
                .sort((a, b) => a.t - b.t);
            return { sku, index, name: product ? productLabel(product) : sku, points };
        });
        renderPriceChart(series);
    }
    catch (error) {
        if (request === overviewState.priceToken)
            $('#price-chart').innerHTML = `<div class="chart-empty">${esc(error.message)}</div>`;
    }
}
$('#price-controls').addEventListener('change', event => {
    if (!event.target.matches('input[type=checkbox]'))
        return;
    overviewState.selected = [...$('#price-controls').querySelectorAll('input:checked')].map(input => input.value);
    loadPriceSeries();
});

async function loadOverviewCharts(force = false) {
    if (!state?.products || document.hidden || selection.dataset.tab !== 'overview')
        return;
    if (!force && Date.now() - overviewState.loadedAt < 30000)
        return;
    overviewState.loadedAt = Date.now();
    const request = ++overviewState.token;
    const priceUpdate = loadPriceSeries();
    try {
        const ratingResults = await Promise.all(RATINGS.map(rating => fetchRecords({ kind: 'reviews', rating: String(rating), size: 1 })));
        if (request !== overviewState.token)
            return;
        renderBarList($('#rating-chart'), RATINGS.map((rating, i) => ({ label: rating + ' 星', value: ratingResults[i].total })), '暂无评价，采集后显示评分分布');
    }
    catch (error) {
        overviewState.loadedAt = 0;
    }
    await priceUpdate;
}
