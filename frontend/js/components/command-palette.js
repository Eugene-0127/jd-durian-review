// Command palette (Ctrl+K / Cmd+K): jump to a page or run a common action.
const palette = document.createElement('dialog');
palette.id = 'command-palette';
palette.className = 'palette';
palette.setAttribute('aria-label', '命令面板');
palette.innerHTML = `<div class="palette-search"><input id="palette-input" type="search" placeholder="输入命令，例如：开始采集、价格历史" aria-label="搜索命令" autocomplete="off"></div>
<ul id="palette-list" class="palette-list" role="listbox"></ul>
<div class="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 执行</span><span><kbd>Esc</kbd> 关闭</span></div>`;
document.body.append(palette);
const paletteInput = $('#palette-input'), paletteList = $('#palette-list');
// Actions go through the same buttons the page uses, so enabled/disabled rules are not duplicated here.
function clickAction(name) {
    const button = document.querySelector(`.command [data-action="${name}"]`);
    if (!button || button.hidden || button.disabled) {
        toast('当前状态下不能执行这个操作', true);
        return;
    }
    button.click();
}
const commands = [
    ...[...document.querySelectorAll('.top-nav button[data-tab]')].map(button => ({
        group: '跳转', label: button.textContent.trim(), run: () => button.click()
    })),
    { group: '采集', label: '开始采集', run: () => clickAction('start') },
    { group: '采集', label: '连接 / 登录京东', run: () => clickAction('login') },
    { group: '采集', label: '继续任务', run: () => clickAction('resume') },
    { group: '采集', label: '停止采集', run: () => clickAction('stop') },
    { group: '设置', label: '切换深色模式', run: () => $('#theme-toggle').click() },
    { group: '数据', label: '导出评价 CSV', run: () => {
            const link = document.createElement('a');
            link.href = '/api/export?kind=reviews';
            link.download = '';
            link.click();
        } }
];
let paletteItems = [], paletteActive = 0;
function renderPalette() {
    const q = paletteInput.value.trim().toLowerCase();
    paletteItems = commands.filter(c => !q || c.label.toLowerCase().includes(q) || c.group.toLowerCase().includes(q));
    paletteActive = Math.min(paletteActive, Math.max(0, paletteItems.length - 1));
    paletteList.innerHTML = paletteItems.length
        ? paletteItems.map((c, i) => `<li role="option" class="palette-item${i === paletteActive ? ' active' : ''}" aria-selected="${i === paletteActive}" data-index="${i}"><span>${esc(c.label)}</span><small>${esc(c.group)}</small></li>`).join('')
        : '<li class="palette-empty">没有匹配的命令</li>';
}
function runPalette(index) {
    const command = paletteItems[index];
    if (!command)
        return;
    palette.close();
    command.run();
}
function openPalette() {
    paletteInput.value = '';
    paletteActive = 0;
    renderPalette();
    palette.showModal();
    paletteInput.focus();
}
document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (palette.open)
            palette.close();
        else
            openPalette();
    }
});
paletteInput.addEventListener('input', () => {
    paletteActive = 0;
    renderPalette();
});
paletteInput.addEventListener('keydown', event => {
    const n = paletteItems.length;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && n) {
        event.preventDefault();
        paletteActive = (paletteActive + (event.key === 'ArrowDown' ? 1 : -1) + n) % n;
        renderPalette();
        paletteList.children[paletteActive]?.scrollIntoView({ block: 'nearest' });
    }
    else if (event.key === 'Enter') {
        event.preventDefault();
        runPalette(paletteActive);
    }
});
paletteList.addEventListener('click', event => {
    const item = event.target.closest('[data-index]');
    if (item)
        runPalette(Number(item.dataset.index));
});
