(() => {
    const root = document.querySelector('#tab-research');
    root.innerHTML = `
    <div class="panel">
      <div class="research-controls">
        <label class="field">榴莲品种<select id="research-variety"><option value="">全部品种</option></select></label>
        <button id="research-refresh" type="button">更新分析</button>
      </div>
      <p class="quiet sampling-note">同一京东评价 ID 只计算一次。所示比例仅代表本地样本。缺少购买信息时，按来源商品详情推断品种，跨品种共享的评价保留为未确定。</p>
      <div id="research-status" class="quiet" role="status"></div>
      <div id="research-summary" class="research-summary"></div>
      <details>
        <summary>分级与统计规则</summary>
        <ol>
          <li><strong>统计单位与去重。</strong>同一个京东平台评价 ID 即使出现在多个商品 SKU 下，也只计为一条评价。同一 ID 有多个副本时，优先选有追评的记录，再按正文长度和最近采集时间选择。缺少平台评价 ID 的评价按原记录保留。</li>
          <li><strong>分析纳入与人工复核。</strong>系统默认排除没有追评、且正文为空或只有平台占位语的评价。不同评价 ID 的正文和追评去除标点、空格等字符后完全相同，且合计至少有 15 个字符时，也默认排除。重复文案是疑似模板的复核线索。人工复核可调整纳入状态，原始记录仍可查阅。</li>
          <li><strong>榴莲品种归类。</strong>先看购买规格，再查购买商品。缺少购买 SKU 时，参考来源商品的品种参数，缺少参数时参考标题。来源冲突时不强行归类。</li>
          <li><strong>七档喜好分级与比例。</strong>人工评级优先。自动分级时，京东 1 至 5 星通常依次对应第 2 至第 6 档。出现明确的强烈喜好措辞，且星级与措辞一致或缺失时，可归入第 1 档「极其厌恶」或第 7 档「超级喜欢」。缺少分级依据或同一 ID 的星级冲突时，标为未分级。各档占比等于该档评价数除以同组已分级评价数。这是基于评论和星级的喜好估计。</li>
          <li><strong>风味词与因素的提及率。</strong>词云、雷达图和因素统计使用正文与追评。同一条评价在同一个词或同一个维度上最多计一次。提及率等于提及该词或维度的评价数除以同组纳入分析的评价数。例如，「有点苦」和「不会发苦」都计为一次苦味提及。</li>
          <li><strong>地区与样本范围。</strong>地区以人工核实的信息为准，缺失时记为「未知」。现有记录缺少可去重的消费者标识和人口属性，因此无法计算独立消费者人数或不同人群的比例。各项统计描述本系统已采集的评价样本。</li>
        </ol>
      </details>
    </div>
    <div class="panel">
        <h2 id="research-preference-title">七档喜好分布</h2>
        <div class="research-preference-layout">
        <div id="research-preference-wrap" role="group" aria-labelledby="research-preference-title">
          <canvas id="research-preference" width="860" height="620" aria-hidden="true"></canvas>
          <div id="research-preference-axes" aria-hidden="true"></div>
          <div id="research-preference-points"></div>
          <div id="research-preference-tooltip" aria-hidden="true" hidden></div>
        </div>
        <div id="research-preference-values" class="research-chart-values"></div>
        </div>
    </div>
    <div class="panel"><h2>品种喜好对比</h2><div id="research-groups" class="table-wrap"></div></div>
    <div class="panel"><h2>商品形态喜好对比</h2><div id="research-forms" class="table-wrap"></div></div>
    <div class="panel"><h2>购买体验因素</h2><p class="quiet">喜欢及以上比例按提到该因素且已分级的评价计算。</p><div id="research-factors" class="table-wrap"></div></div>
    <div class="research-grid">
      <div class="panel"><h2>感官维度</h2><div id="research-radar-wrap"><canvas id="research-radar" width="860" height="620"></canvas><div id="research-radar-tooltip" aria-hidden="true" hidden></div></div><div id="research-sensory" class="research-chart-values"></div></div>
      <div class="panel"><h2>风味关键词</h2><div id="research-cloud" class="research-cloud"></div><details><summary>感官维度词表</summary><div id="research-glossary" class="table-wrap"></div></details></div>
    </div>
    <div class="panel"><h2>消费者地区分布</h2><p id="research-region-note" class="quiet"></p><div id="research-regions" class="table-wrap"></div></div>
    <div class="panel">
      <h2>评价复核</h2>
      <form id="research-search" class="research-controls">
        <label class="field">复核范围<select name="status"><option value="flagged">需核查或已排除</option><option value="all">全部去重评价</option><option value="included">已纳入</option><option value="excluded">已排除</option></select></label>
        <label class="field">检索评价<input name="q" type="search" placeholder="正文、SKU 或评价 ID"></label>
        <button>查询</button>
      </form>
      <div id="research-audit"></div><div id="research-pager" class="record-pager"></div>
    </div>`;
    const select = root.querySelector('#research-variety');
    const search = root.querySelector('#research-search');
    const audit = root.querySelector('#research-audit');
    const summary = root.querySelector('#research-status');
    const formatPercent = (count, total) => total ? (100 * count / total).toFixed(1) + '%' : '—';
    const numeric = n => n.toLocaleString('zh-CN');
    let cloudMotion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    let page = 1;
    let sequence = 0;
    let current;
    let submittedSearch = { status: 'flagged', q: '' };
    function drawPreference(levels, counts, scored) {
        const wrap = root.querySelector('#research-preference-wrap');
        const canvas = root.querySelector('#research-preference');
        const axes = root.querySelector('#research-preference-axes');
        const markers = root.querySelector('#research-preference-points');
        const tooltip = root.querySelector('#research-preference-tooltip');
        const ctx = canvas.getContext('2d');
        const left = 106, right = 804, top = 73, bottom = 524;
        const xPercent = x => x / canvas.width * 100;
        const yPercent = y => y / canvas.height * 100;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        markers.replaceChildren();
        tooltip.hidden = true;
        axes.innerHTML = [100, 75, 50, 25, 0].map(share => {
            const y = bottom - (bottom - top) * share / 100;
            ctx.beginPath();
            ctx.moveTo(left, y);
            ctx.lineTo(right, y);
            ctx.strokeStyle = share ? '#d9e3d4' : '#a9bba4';
            ctx.lineWidth = 2;
            ctx.stroke();
            return `<span class="share" style="left:${xPercent(left)}%;top:${yPercent(y)}%">${share}%</span>`;
        }).join('');
        const points = levels.map((label, i) => ({
            label, count: counts[i],
            x: left + (right - left) * i / (levels.length - 1),
            y: bottom - (bottom - top) * counts[i] / (scored || 1),
        }));
        axes.insertAdjacentHTML('beforeend', points.map(({ x }, i) => `<span class="level" style="left:${xPercent(x)}%;top:${yPercent(bottom + 24)}%">${i + 1}</span>`).join(''));
        if (scored) {
            ctx.beginPath();
            points.forEach(({ x, y }, i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
            ctx.strokeStyle = '#4d7950';
            ctx.lineWidth = 4;
            ctx.lineJoin = 'round';
            ctx.stroke();
            points.forEach(({ label, count, x, y }) => {
                const marker = document.createElement('button');
                const description = `${label} · ${numeric(count)} / ${numeric(scored)} 条 · ${formatPercent(count, scored)}`;
                marker.type = 'button';
                marker.setAttribute('aria-label', description);
                marker.style.left = xPercent(x) + '%';
                marker.style.top = yPercent(y) + '%';
                const show = () => {
                    tooltip.textContent = description;
                    tooltip.hidden = false;
                    const centerX = wrap.clientWidth * x / canvas.width;
                    const centerY = wrap.clientHeight * y / canvas.height;
                    tooltip.style.left = Math.max(0, Math.min(centerX - tooltip.offsetWidth / 2, wrap.clientWidth - tooltip.offsetWidth)) + 'px';
                    tooltip.style.top = (centerY > tooltip.offsetHeight + 12 ? centerY - tooltip.offsetHeight - 12 : centerY + 15) + 'px';
                };
                const hide = () => { tooltip.hidden = true; };
                marker.onpointerenter = marker.onfocus = show;
                marker.onpointerleave = marker.onblur = hide;
                markers.append(marker);
            });
        }
        root.querySelector('#research-preference-values').innerHTML = `
      <p>${scored ? '以 ' + numeric(scored) + ' 条已分级评价为基数' : '暂无已分级评价'}</p>
      <dl>${points.map(({ label, count }, i) => `
        <div><dt>${i + 1} · ${esc(label)}</dt><dd>${numeric(count)} 条 · ${formatPercent(count, scored)}</dd></div>`).join('')}</dl>`;
    }
    function drawRadar(dimensions, total) {
        const canvas = root.querySelector('#research-radar');
        const tooltip = root.querySelector('#research-radar-tooltip');
        const ctx = canvas.getContext('2d');
        const origin = [430, 310], radius = 180;
        const step = 2 * Math.PI / dimensions.length;
        tooltip.hidden = true;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const point = (i, fraction) => {
            const angle = i * step - Math.PI / 2;
            return [origin[0] + radius * fraction * Math.cos(angle), origin[1] + radius * fraction * Math.sin(angle)];
        };
        const values = dimensions.map(d => total ? d.count / total : 0);
        const max = Math.max(.1, Math.ceil(Math.max(...values) * 10) / 10);
        const trace = points => {
            ctx.beginPath();
            points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
            ctx.closePath();
        };
        ctx.strokeStyle = '#b9cbb2';
        ctx.lineWidth = 2;
        for (const fraction of [.25, .5, .75, 1]) {
            trace(dimensions.map((_, i) => point(i, fraction)));
            ctx.stroke();
        }
        ctx.font = '28px ' + getComputedStyle(canvas).fontFamily;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const labels = [];
        dimensions.forEach((d, i) => {
            const [x, y] = point(i, 1.47);
            labels.push({ x, y, halfWidth: ctx.measureText(d.name).width / 2 });
            ctx.beginPath();
            ctx.moveTo(...origin);
            ctx.lineTo(...point(i, 1));
            ctx.stroke();
            ctx.fillStyle = '#1d3828';
            ctx.fillText(d.name, x, y);
        });
        if (total) {
            trace(values.map((value, i) => point(i, value / max)));
            ctx.fillStyle = 'rgba(91,132,73,.30)';
            ctx.strokeStyle = '#4d7950';
            ctx.lineWidth = 4;
            ctx.fill();
            ctx.stroke();
        }
        canvas.onpointermove = event => {
            const bounds = canvas.getBoundingClientRect();
            const left = event.clientX - bounds.left;
            const top = event.clientY - bounds.top;
            const x = left * canvas.width / bounds.width;
            const y = top * canvas.height / bounds.height;
            const dx = x - origin[0], dy = y - origin[1];
            const distance = Math.hypot(dx, dy);
            let axis = labels.findIndex(label => Math.abs(x - label.x) <= label.halfWidth + 8 && Math.abs(y - label.y) <= 20);
            if (axis < 0 && distance >= 18 && distance <= radius * 1.12) {
                axis = (Math.round((Math.atan2(dy, dx) + Math.PI / 2) / step) + dimensions.length) % dimensions.length;
            }
            tooltip.hidden = !total || axis < 0;
            if (tooltip.hidden)
                return;
            const { name, count } = dimensions[axis];
            tooltip.textContent = `${name} · ${numeric(count)} / ${numeric(total)} 条 · ${formatPercent(count, total)}`;
            tooltip.style.left = Math.max(0, Math.min(left + 12, bounds.width - tooltip.offsetWidth)) + 'px';
            tooltip.style.top = (top > tooltip.offsetHeight + 10 ? top - tooltip.offsetHeight - 8 : top + 12) + 'px';
        };
        canvas.onpointerleave = () => { tooltip.hidden = true; };
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `${dimensions.length} 个感官维度的评价提及率雷达图`);
        canvas.setAttribute('aria-describedby', 'research-sensory');
        root.querySelector('#research-sensory').innerHTML = total ?
            `<p>提及率 · 外圈 ${formatPercent(max, 1)}</p>
       <dl>${dimensions.map(({ name, count }) => `<div><dt>${esc(name)}</dt><dd>${formatPercent(count, total)}</dd></div>`).join('')}</dl>` :
            '<p>暂无可统计的评价。</p>';
    }
    function drawWordCloud(words, total) {
        const cloud = root.querySelector('#research-cloud');
        if (!words.length) {
            cloud.innerHTML = '<p class="quiet">暂无命中感官词库的评价。</p>';
            return;
        }
        cloud.innerHTML = '<div class="cloud-surface"><div class="cloud-stage" tabindex="0" aria-label="感官评价词云，按空格键切换动画"><div class="cloud-shape" role="group" aria-label="榴莲轮廓感官评价关键词词云"></div></div><div class="cloud-tooltip" aria-hidden="true" hidden></div></div>';
        const surface = cloud.firstElementChild;
        const stage = surface.firstElementChild;
        const shape = stage.firstElementChild;
        const tooltip = cloud.querySelector('.cloud-tooltip');
        stage.classList.toggle('paused', !cloudMotion);
        const ctx = document.createElement('canvas').getContext('2d');
        const cx = 300, cy = 247;
        const shellX = 263, shellY = 192;
        const radiusX = 231, radiusY = 161;
        const spikes = 26;
        const outline = [];
        for (let i = 0; i < 2 * spikes; i++) {
            const angle = -Math.PI / 2 + (i + .5) * Math.PI / spikes;
            const depth = i % 2 === 0 ? .98 + .035 * Math.cos(i * 1.6) : .91;
            outline.push([cx + shellX * Math.cos(angle) * depth, cy + shellY * Math.sin(angle) * depth]);
        }
        outline.push([288, 65], [296, 45], [311, 27], [332, 15], [344, 17], [349, 25], [343, 32], [326, 39], [313, 51], [309, 65]);
        shape.style.setProperty('--cloud-outline', `polygon(${outline.map(([x, y]) => `${x / 6}% ${y / 4.6}%`).join(',')})`);
        const family = getComputedStyle(cloud).fontFamily;
        const palette = ['#653d28', '#8f5b35', '#aa7936', '#77472e', '#b78b49', '#94643d'];
        const peak = words[0][1];
        const spots = [];
        for (let y = cy - radiusY; y <= cy + radiusY; y += 4) {
            for (let x = cx - radiusX; x <= cx + radiusX; x += 4) {
                if (((x - cx) / radiusX) ** 2 + ((y - cy) / radiusY) ** 2 < 1)
                    spots.push({ x, y });
            }
        }
        const geometry = (word, size, turn) => {
            ctx.font = `600 ${size}px ${family}`;
            const w = ctx.measureText(word).width / 2;
            const h = size * .55;
            const a = turn * Math.PI / 180;
            return {
                halfW: w * Math.abs(Math.cos(a)) + h * Math.abs(Math.sin(a)) + 8,
                halfH: w * Math.abs(Math.sin(a)) + h * Math.abs(Math.cos(a)) + 8
            };
        };
        for (let scale = 1;; scale *= .9) {
            const placed = [];
            for (const [i, [word, count]] of words.entries()) {
                const size = (18 + 84 * (count / peak) ** .63) * scale;
                const turn = [0, -5, 7, 0, -8, 5, 0, 8][i % 8];
                const { halfW, halfH } = geometry(word, size, turn);
                const angle = i * Math.PI * (3 - Math.sqrt(5));
                const spread = i === 0 ? 0 : .18 + .67 * Math.sqrt(i / words.length);
                const targetX = cx + radiusX * spread * Math.cos(angle);
                const targetY = cy + radiusY * spread * Math.sin(angle);
                let spot;
                let best = Infinity;
                for (const candidate of spots) {
                    const { x, y } = candidate;
                    const distance = ((x - targetX) / radiusX) ** 2 + ((y - targetY) / radiusY) ** 2;
                    const edge = ((Math.abs(x - cx) + halfW) / radiusX) ** 2 + ((Math.abs(y - cy) + halfH) / radiusY) ** 2;
                    if (distance >= best || edge >= 1 ||
                        placed.some(p => Math.abs(x - p.x) < halfW + p.halfW && Math.abs(y - p.y) < halfH + p.halfH))
                        continue;
                    spot = candidate;
                    best = distance;
                }
                if (!spot)
                    break;
                placed.push({ ...spot, halfW, halfH, word, count, size, turn });
            }
            if (placed.length !== words.length)
                continue;
            for (const [index, { word, count, x, y, size, turn }] of placed.entries()) {
                const label = document.createElement('span');
                label.className = 'cloud-word';
                const text = document.createElement('span');
                text.textContent = word;
                label.append(text);
                label.dataset.description = `${word} · ${numeric(count)} / ${numeric(total)} 条 · ${formatPercent(count, total)}`;
                label.setAttribute('aria-label', label.dataset.description);
                label.style.cssText = `left:${x / 6}%;top:${y / 4.6}%;font-size:${size / 6}cqw;font-weight:600;--word-angle:${turn}deg;color:${palette[index % palette.length]}`;
                const direction = index * 2.4;
                label.style.setProperty('--drift-x', `${.95 * Math.cos(direction)}cqw`);
                label.style.setProperty('--drift-y', `${.8 * Math.sin(direction + .7)}cqw`);
                label.style.setProperty('--duration', `${2.8 + index % 6 * .37}s`);
                label.style.setProperty('--delay', `-${index % 11 * .33}s`);
                shape.append(label);
            }
            break;
        }
        enableWordCloudInteraction(surface, stage, shape, tooltip);
    }
    function enableWordCloudInteraction(cloud, stage, shape, tooltip) {
        let activeWord;
        let drag;
        let pitch = 0;
        let yaw = 0;
        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
        function showWord(word) {
            if (activeWord === word)
                return;
            activeWord?.removeAttribute('data-active');
            activeWord = word;
            tooltip.hidden = !word;
            if (!word)
                return;
            word.setAttribute('data-active', '');
            tooltip.textContent = word.dataset.description;
            const bounds = cloud.getBoundingClientRect();
            const target = word.getBoundingClientRect();
            const center = (target.left + target.right) / 2 - bounds.left;
            tooltip.style.left = clamp(center - tooltip.offsetWidth / 2, 0, bounds.width - tooltip.offsetWidth) + 'px';
            tooltip.style.top = Math.max(0, target.top - bounds.top - tooltip.offsetHeight - 6) + 'px';
        }
        function toggleMotion() {
            cloudMotion = !cloudMotion;
            stage.classList.toggle('paused', !cloudMotion);
        }
        cloud.onpointermove = event => {
            if (!drag) {
                showWord(event.target.closest('.cloud-word'));
                return;
            }
            if (event.pointerId !== drag.id)
                return;
            if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5)
                return;
            drag.moved = true;
            if (!drag.onStage)
                return;
            stage.classList.add('dragging');
            pitch = clamp(drag.pitch - (event.clientY - drag.y) * .28, -30, 30);
            yaw = clamp(drag.yaw + (event.clientX - drag.x) * .32, -45, 45);
            shape.style.transform = `rotateX(${pitch}deg) rotateY(${yaw}deg)`;
        };
        cloud.onpointerleave = () => showWord(null);
        cloud.onpointerdown = event => {
            if (!event.isPrimary || event.button !== 0)
                return;
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY, pitch, yaw,
                onStage: stage.contains(event.target), onWord: !!event.target.closest('.cloud-word'), moved: false };
            cloud.setPointerCapture(event.pointerId);
            showWord(null);
        };
        cloud.onpointerup = event => {
            if (drag?.id !== event.pointerId)
                return;
            const target = document.elementFromPoint(event.clientX, event.clientY);
            if (!drag.moved && !drag.onWord && cloud.contains(target) && !target.closest('.cloud-word')) {
                toggleMotion();
            }
        };
        cloud.onlostpointercapture = event => {
            if (drag?.id !== event.pointerId)
                return;
            drag = null;
            stage.classList.remove('dragging');
        };
        stage.addEventListener('keydown', event => {
            if (event.key !== ' ' || event.repeat)
                return;
            event.preventDefault();
            toggleMotion();
        });
    }
    function render(data) {
        current = data;
        const variety = select.value;
        select.innerHTML = '<option value="">全部品种</option>' + data.varieties.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
        select.value = variety;
        const { total, scored, counts } = data.preference;
        const unique = total + data.excluded;
        const cards = [['纳入评价', total], ['已分级', scored], ['未分级', total - scored]];
        root.querySelector('#research-summary').innerHTML = cards.map(([label, n]) => `<div><strong>${numeric(n)}</strong><span>${label}</span></div>`).join('');
        const exclusions = Object.entries(data.reasons).map(([label, n]) => `${label} ${numeric(n)} 条`).join(' · ');
        summary.textContent = `原始 ${numeric(data.raw)} 条 · 去重后 ${numeric(unique)} 条` +
            (exclusions ? ` · 排除 ${numeric(data.excluded)} 条（${exclusions}）` : '');
        drawPreference(data.levels, counts, scored);
        const inferred = data.variety_basis?.['来源商品推断'] || 0;
        if (inferred) summary.textContent += ` · 纳入样本中有 ${numeric(inferred)} 条按来源商品推断品种`;
        drawRadar(data.sensory, total);
        drawWordCloud(data.words, total);
        table('#research-glossary', ['感官维度', '识别的日常用词'], data.glossary.map(([name, words]) => [esc(name), words.map(esc).join('、')]));
        for (const [id, name, groups] of [
            ['#research-groups', '品种', data.by_variety], ['#research-forms', '商品形态', data.by_form || []]
        ]) {
            table(id, [name, '纳入评价', '样本占比', '未分级', ...data.levels], groups.map(g => [esc(g.name), g.total, formatPercent(g.total, total), g.unknown,
                ...g.counts.map(n => `${formatPercent(n, g.scored)} (${n})`)]));
        }
        table('#research-factors', ['因素', '提及条数', '提及率', '已分级', '喜欢及以上'], data.factors.map(g => [esc(g.name), g.total, formatPercent(g.total, total), g.scored,
            formatPercent(g.counts.slice(4).reduce((sum, n) => sum + n, 0), g.scored)]));
        const known = data.by_region.filter(g => g.name !== '未知');
        const covered = known.reduce((sum, group) => sum + group.total, 0);
        root.querySelector('#research-region-note').textContent =
            `地区已核实 ${covered} 条 · 未知 ${total - covered} 条。评价记录没有去重消费者标识或人口属性。`;
        const regions = root.querySelector('#research-regions');
        if (known.length)
            table('#research-regions', ['地区', '评价条数', '已知地区内占比', '未分级', ...data.levels], known.map(g => [esc(g.name), g.total, formatPercent(g.total, covered), g.unknown,
                ...g.counts.map(n => `${formatPercent(n, g.scored)} (${n})`)]));
        else
            regions.textContent = '暂无已核实的消费者地区，无法对比。';
        renderAudit(data);
    }
    function renderAudit(data) {
        audit.innerHTML = data.reviews.map((row, i) => `
      <details><summary>${row.excluded ? '已排除' : '已纳入'} · ${esc(row.flag || row.variety)} · ${esc(row.content.slice(0, 72) || row.identity)}</summary>
        <p class="quiet">SKU ${esc(row.sku)} · ${esc(row.identity)} · ${row.copy_count} 条来源记录 · ${row.rating ?? '未知'} 星 · ${row.score ?? '未分级'} / 7（${esc(row.basis)}）</p>
        <p class="quiet">${esc(row.variety)}（${esc(row.variety_basis)}）</p>
        <blockquote>${esc(row.content || '正文为空')}${row.append_text ? '\n追评：' + esc(row.append_text) : ''}</blockquote>
        <p class="quiet">${Object.entries(row.sensory).map(([name, terms]) => esc(name) + '（' + terms.map(esc).join('、') + '）').join(' · ') || '本条未命中感官词库。'}</p>
        <form data-index="${i}">
          <div class="research-controls">
            <label class="field">纳入状态<select name="decision">
              ${[['auto', '自动判断'], ['keep', '人工纳入'], ['exclude', '人工排除']].map(([value, label]) => `<option value="${value}" ${row.decision === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select></label>
            <label class="field">人工喜好等级<select name="score"><option value="">自动判断</option>
              ${data.levels.map((label, index) => `<option value="${index + 1}" ${row.manual_score === index + 1 ? 'selected' : ''}>${index + 1} · ${esc(label)}</option>`).join('')}
            </select></label>
            <label class="field">核实的省级地区<select name="region"><option value="">未知</option>
              ${data.regions.map(region => `<option value="${esc(region)}" ${row.region === region ? 'selected' : ''}>${esc(region)}</option>`).join('')}
            </select></label>
          </div>
          <label class="field">复核依据<textarea name="note" maxlength="300" placeholder="填写判定依据或已核实的地区来源">${esc(row.note)}</textarea></label>
          <button>保存复核</button>
        </form>
      </details>`).join('') || '<p class="quiet">没有符合条件的评价。</p>';
        const pages = Math.max(1, Math.ceil(data.review_count / 10));
        root.querySelector('#research-pager').innerHTML = `
      <span>共 ${data.review_count} 条 · 第 ${data.page} / ${pages} 页</span><div>
      <button data-step="-1" ${data.page <= 1 ? 'disabled' : ''}>上一页</button>
      <button data-step="1" ${data.page >= pages ? 'disabled' : ''}>下一页</button></div>`;
    }
    async function load() {
        const request = ++sequence;
        summary.textContent = '正在统计本地评价…';
        try {
            const params = new URLSearchParams({ variety: select.value, page, ...submittedSearch });
            const response = await fetch('/api/research?' + params);
            const data = await response.json();
            if (request !== sequence)
                return;
            if (!response.ok)
                throw Error(data.error || '分析加载失败');
            if (select.value && !data.varieties.includes(select.value)) {
                select.value = '';
                page = 1;
                return load();
            }
            const lastPage = Math.max(1, Math.ceil(data.review_count / 10));
            if (page > lastPage) {
                page = lastPage;
                return load();
            }
            render(data);
        }
        catch (error) {
            if (request === sequence)
                summary.textContent = '分析加载失败：' + error.message;
        }
    }
    document.querySelector('[data-tab=research]').addEventListener('click', load);
    root.querySelector('#research-refresh').addEventListener('click', load);
    select.addEventListener('change', () => { page = 1; load(); });
    search.addEventListener('submit', event => {
        event.preventDefault();
        submittedSearch = Object.fromEntries(new FormData(search));
        page = 1;
        load();
    });
    root.querySelector('#research-pager').addEventListener('click', event => {
        if (!event.target.dataset.step)
            return;
        page += Number(event.target.dataset.step);
        load();
    });
    audit.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.target;
        const button = form.querySelector('button');
        const review = current.reviews[Number(form.dataset.index)];
        const values = Object.fromEntries(new FormData(form));
        button.disabled = true;
        try {
            await api('research', { ...values, identity: review.identity, score: values.score ? Number(values.score) : null });
            toast('复核结果已保存');
            await load();
        }
        catch (error) {
            toast(error.message, true);
        }
        finally {
            button.disabled = false;
        }
    });
})();
