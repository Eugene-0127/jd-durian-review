$('#filter-options').innerHTML = ['全部', '好评', '中评', '差评', '追评'].map(x => `<label><input type="checkbox" value="${x}" name="filter">${x}</label>`).join('');
document.querySelector('#settings-form .panel').insertAdjacentHTML('afterbegin', '<div class="banner"><label><input name="incremental" type="checkbox"> 增量优先</label><div class="hint">最新排序与日期顺序可确认时，连续两批均为本地已知评价就停止翻页。取消后按上限补采历史。追评仍单独检查；分页可能包含旧评价。</div></div>');
document.querySelector('#tab-data').classList.remove('data-section');
function selectedFilters() {
    return [...document.querySelectorAll('#filter-options input:checked')].map(e => e.value);
}
function readOverrides() {
    return Object.fromEntries([...document.querySelectorAll('#filter-quotas input')]
        .filter(e => e.value !== '').map(e => [e.dataset.name, Number(e.value)]));
}
function renderQuotas(limits = readOverrides()) {
    const names = selectedFilters();
    const fixed = names.filter(name => limits[name] != null);
    const left = Number($('#settings-form').elements.max_reviews.value) -
        fixed.reduce((n, key) => n + limits[key], 0);
    const count = names.length - fixed.length;
    let i = 0;
    $('#filter-quotas').innerHTML = names.map(name => {
        const quota = limits[name] ?? (Math.floor(left / count) + Number(i++ < left % count));
        return `<label class="field">${esc(name)}上限<input type="number" min="1" max="5000"
      data-name="${esc(name)}" value="${limits[name] ?? ''}" placeholder="自动 ${Math.max(0, quota)}"></label>`;
    }).join('');
}
$('#filter-options').onchange = () => renderQuotas();
$('#filter-quotas').onchange = () => renderQuotas();
$('#settings-form').elements.max_reviews.onchange = () => renderQuotas();
function settings() {
    const form = $('#settings-form');
    const values = {};
    for (const k of Object.keys(state.settings)) {
        const field = form.elements.namedItem(k);
        if (field)
            values[k] = field.type === 'checkbox' ? field.checked :
                (field.type === 'number' ? Number(field.value) : field.value);
    }
    return { ...values, filters: selectedFilters(), filter_limits: readOverrides() };
}
function hydrate(config) {
    const form = $('#settings-form');
    for (const [key, value] of Object.entries(config)) {
        const input = form.elements.namedItem(key);
        if (input) {
            if (input.type === 'checkbox')
                input.checked = value;
            else
                input.value = value;
        }
    }
    form.querySelectorAll('[name=filter]').forEach(e => e.checked = config.filters.includes(e.value));
    renderQuotas(config.filter_limits || {});
    hydrated = true;
    savedBaseline = JSON.stringify(settings());
    updateDirty();
}
// Inline validation for numeric fields, and an unsaved-changes indicator.
let savedBaseline = null;
const settingsForm = $('#settings-form');
function validateField(input) {
    const label = input.closest('label.field');
    let message = '';
    if (input.type === 'number' && input.value !== '') {
        const value = Number(input.value);
        if (input.min !== '' && value < Number(input.min))
            message = `不能小于 ${input.min}`;
        else if (input.max !== '' && value > Number(input.max))
            message = `不能大于 ${input.max}`;
    }
    input.setAttribute('aria-invalid', String(Boolean(message)));
    input.classList.toggle('is-invalid', Boolean(message));
    if (label) {
        let error = label.querySelector('.field-error');
        if (!error) {
            error = document.createElement('span');
            error.className = 'field-error';
            label.append(error);
        }
        error.textContent = message;
    }
    return !message;
}
function validateAll() {
    let ok = true;
    for (const input of settingsForm.querySelectorAll('input[type=number]'))
        ok = validateField(input) && ok;
    if (!ok)
        settingsForm.querySelector('.is-invalid')?.focus();
    return ok;
}
function isDirty() {
    return savedBaseline !== null && JSON.stringify(settings()) !== savedBaseline;
}
function updateDirty() {
    if (savedBaseline === null)
        return;
    const dirty = isDirty(), status = $('#save-status');
    status.textContent = dirty ? '有未保存的修改' : '所有修改已保存';
    status.classList.toggle('is-dirty', dirty);
}
settingsForm.addEventListener('input', event => {
    if (event.target.matches('input[type=number]'))
        validateField(event.target);
    updateDirty();
});
settingsForm.addEventListener('change', updateDirty);
window.addEventListener('beforeunload', event => {
    if (isDirty()) {
        event.preventDefault();
        event.returnValue = '';
    }
});
$('#settings-form').onsubmit = async (e) => { e.preventDefault(); if (!validateAll()) {
    toast('请先修正标红的字段', true);
    return;
} try {
    await api('settings', settings());
    savedBaseline = JSON.stringify(settings());
    updateDirty();
    await refresh();
    toast('设置已保存');
}
catch (e) {
    toast(e.message, true);
} };
document.querySelectorAll('[data-action]').forEach(b => b.onclick = async () => { b.dataset.submitting = '1'; b.disabled = true; try {
    const action = b.dataset.action;
    if (action === 'start') {
        if (!validateAll())
            throw Error('请先修正标红的字段');
        await api('settings', settings());
        savedBaseline = JSON.stringify(settings());
        updateDirty();
    }
    await api(action);
    toast(action === 'login' ? '正在打开 Edge，请在浏览器中登录京东' : action === 'stop' ? '已发出停止请求' : '任务已提交');
    await refresh();
}
catch (e) {
    toast(e.message, true);
}
finally {
    delete b.dataset.submitting;
    b.disabled = false;
    if (state)
        paintTaskActions(state);
} });
$('#tab-settings').insertAdjacentHTML('beforeend', `<div class="panel" style="margin-top:24px"><h2>导入已有的京东会话</h2><p class="quiet">如果常用浏览器可以正常查看商品和评价，可在这里导入该浏览器的京东 Cookie。内容只发送到本机服务，不写入任务配置或日志。不要发送到聊天或分享给他人。</p><details><summary>怎样取得自己的 Cookie</summary><p class="quiet">在你已登录的京东商品页按 F12 → 网络（Network）→ 刷新页面 → 选择发往京东的页面请求 → 标头（Headers）→ 请求标头（Request Headers）→ 复制 Cookie 的完整值。也支持浏览器导出的 Cookie JSON 文件。</p></details><label class="field">京东 Cookie（仅本机输入）<textarea id="session-cookie" autocomplete="off" spellcheck="false" placeholder="Cookie: … 或 Cookie JSON 数组" style="-webkit-text-security:disc"></textarea></label><div class="row" style="margin-top:12px"><input type="file" id="cookie-file" accept=".json,.txt" aria-label="选择本机 Cookie 文件"><button type="button" id="import-session">导入京东会话</button><span class="hint">提交后立即清空输入。导入不能保证解除京东访问频控。</span></div></div>`);
$('#cookie-file').onchange = async (e) => { const file = e.target.files[0]; if (file) {
    if (file.size > 90000) {
        toast('Cookie 文件过大', true);
        return;
    }
    $('#session-cookie').value = await file.text();
} };
$('#import-session').onclick = async () => { const b = $('#import-session'); b.disabled = true; const cookie_text = $('#session-cookie').value; $('#session-cookie').value = ''; $('#cookie-file').value = ''; try {
    await api('session', { cookie_text });
    toast('会话导入任务已提交，导入后请试采验证');
    await refresh();
}
catch (e) {
    toast(e.message, true);
}
finally {
    b.disabled = false;
} };
$('#tab-data').insertAdjacentHTML('afterbegin', `<div class="panel"><h2>导入 JSON</h2><div class="row"><input type="file" id="dataset-file" accept=".json" aria-label="选择 JSON 文件"><button id="import-data">导入商品和评价</button></div></div>`);
$('#import-data').onclick = async () => { const file = $('#dataset-file').files[0]; if (!file) {
    toast('请选择 JSON 文件', true);
    return;
} if (file.size > 20000000) {
    toast('文件不能超过20MB', true);
    return;
} const b = $('#import-data'); b.disabled = true; try {
    const result = await api('import', JSON.parse(await file.text()));
    toast(result.duplicate ? '这份文件已导入，无需重复' : `已导入 #${result.run_id - (state?.task_number_base || 0)} · 评分 ${result.coverage.rated}/${result.reviews} · 标签 ${result.coverage.tagged}/${result.reviews} · 有价格商品 ${result.coverage.priced}/${result.products}`);
    await refresh();
}
catch (e) {
    toast(e.message, true);
}
finally {
    b.disabled = false;
} };
