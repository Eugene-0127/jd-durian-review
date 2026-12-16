// numeric: column indexes whose values are right-aligned with tabular figures.
function table(id, headers, rows, numeric = []) {
    const right = new Set(numeric);
    const cls = i => right.has(i) ? ' class="num"' : '';
    $(id).innerHTML = rows.length
        ? `<table><thead><tr>${headers.map((x, i) => `<th${cls(i)}>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => '<tr>' + r.map((c, i) => `<td${cls(i)}>${c}</td>`).join('') + '</tr>').join('')}</tbody></table>`
        : '<div class="empty"><p>尚无记录</p><span>完成采集后，数据会显示在这里。</span></div>';
}
// Status chip: callers pass the raw status text; it is escaped here.
function statusChip(text) {
    const value = String(text ?? '').trim();
    return value ? `<span class="chip">${esc(value)}</span>` : '—';
}
// Five-star rating, rendered as glyphs with an accessible label.
function starRating(rating) {
    if (rating == null)
        return '<span class="quiet">评分未知</span>';
    const n = Math.max(0, Math.min(5, Number(rating) || 0));
    return `<span class="stars" aria-label="${n} 星">${'★'.repeat(n)}<span class="stars-off">${'★'.repeat(5 - n)}</span></span>`;
}
function renderPager(selector, result, query, load) {
    const pager = $(selector), pages = Math.max(1, Math.ceil(result.total / result.size));
    pager.innerHTML = `<span>共 ${result.total} 条 · 第 ${result.page} / ${pages} 页</span><div>
    <button type="button" data-step="-1" ${result.page <= 1 ? 'disabled' : ''}>上一页</button>
    <button type="button" data-step="1" ${result.page >= pages ? 'disabled' : ''}>下一页</button></div>`;
    pager.onclick = event => {
        const button = event.target.closest('button[data-step]');
        if (!button || button.disabled)
            return;
        query.page = result.page + Number(button.dataset.step);
        load();
    };
}
// Mark a container as refetching: keep the old content visible, dimmed, with no layout jump.
function setBusy(selector, busy) {
    document.querySelector(selector)?.classList.toggle('is-busy', busy);
}
