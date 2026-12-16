function table(id, headers, rows) { $(id).innerHTML = rows.length ? `<table><thead><tr>${headers.map(x => '<th>' + esc(x) + '</th>').join('')}</tr></thead><tbody>${rows.map(r => '<tr>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('')}</tbody></table>` : '<div class="empty">尚无记录。完成采集后将在这里显示。</div>'; }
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
