let state = null, token = '', hydrated = false;
const $ = s => document.querySelector(s);
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = value => {
    if (!value)
        return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime()))
        return String(value);
    const pad = n => String(n).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
        pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
};
const statuses = { queued: '排队中', running: '采集中', waiting: '等待人工操作', needs_attention: '需要处理', done: '完成', partial: '部分完成（已有采集数据已保存）', cancelled: '已停止', failed: '失败' };
function runSummary(message) {
    const m = String(message || '').match(/^(done|partial|failed|pending|running):\s*(\d+)$/);
    if (!m)
        return message || '';
    const labels = { done: '完成', partial: '部分完成（已有采集数据已保存）', failed: '失败', pending: '待采集', running: '采集中' };
    return `${labels[m[1]]}：${m[2]} 件商品`;
}
const titles = { overview: '采集概览', research: '消费喜好分析', settings: '采集设置', products: '商品档案', reviews: '评价明细', history: '价格历史', tags: '标签统计', data: '数据管理', help: '使用说明' };
function toast(text, error = false) { const el = $('#toast'); el.textContent = text; el.className = 'toast' + (error ? ' error' : ''); el.style.display = 'block'; clearTimeout(window.toastTimer); window.toastTimer = setTimeout(() => el.style.display = 'none', 6000); }
