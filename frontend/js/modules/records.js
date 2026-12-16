const recordState = { products: { page: 1, q: '' }, reviews: { page: 1, q: '', rating: '' } };
document.body.insertAdjacentHTML('beforeend', '<dialog id="record-details"><div class="detail-heading"><h2 id="detail-title"></h2><button id="close-details">关闭</button></div><div id="detail-reading"></div><dl id="detail-fields" class="detail-fields"></dl></dialog>');
document.querySelector('#close-details').onclick = () => document.querySelector('#record-details').close();
for (const kind of ['products', 'reviews'])
    document.querySelector('#' + kind + '-table').insertAdjacentHTML('afterend', `<div id="${kind}-pager" class="record-pager"></div>`);
document.querySelector('#products-table').insertAdjacentHTML('beforebegin', '<div class="toolbar"><input id="product-search" type="search" placeholder="搜索 SKU、商品或店铺"></div>');
function reviewTags(value) {
    const tags = (value || '').split(',').map(tag => tag.trim().replace(/^页面点击:/, '')).filter(Boolean);
    return [...new Set(tags)];
}
function reviewTagChips(value) {
    return reviewTags(value).map(tag => '<span class="tag-chip">' + esc(tag) + '</span>').join('');
}
function reviewList(rows) {
    const container = $('#reviews-table');
    container.innerHTML = rows.length ? rows.map((r, i) => {
        const tags = reviewTagChips(r.tags);
        return `<article class="review-row">
      <div class="review-meta"><a href="https://item.jd.com/${esc(r.sku)}.html" target="_blank" rel="noreferrer">${esc(r.sku)}</a>
        ${starRating(r.rating)}
        ${r.review_date ? '<time>' + esc(r.review_date) + '</time>' : ''}
        ${r.variant ? '<span class="review-spec">' + esc(r.variant) + '</span>' : ''}</div>
      <button class="detail-button" data-detail="reviews" data-index="${i}">详情</button>
      <p class="review-body">${esc(r.content) || '（无正文）'}</p>
      ${r.append_text ? '<p class="review-append">追评 · ' + esc(r.append_text) + '</p>' : ''}
      ${tags ? '<div class="review-tags">' + tags + '</div>' : ''}
    </article>`;
    }).join('') : '<div class="empty">没有符合条件的评价</div>';
}
async function loadRecords(kind) {
    const s = recordState[kind], request = s.request = (s.request || 0) + 1;
    setBusy('#' + kind + '-table', true);
    try {
        const args = new URLSearchParams({ kind, page: s.page, size: 20, q: s.q, rating: s.rating || '', append: s.append || '', tag: s.tag || '' });
        const response = await fetch('/api/records?' + args), result = await response.json();
        if (request !== s.request)
            return;
        if (!response.ok || result.error)
            throw Error(result.error || '读取记录失败');
        s.rows = result.rows;
        s.total = result.total;
        if (kind === 'reviews') {
            $('#review-tag-options').innerHTML = (result.available_tags || []).map(tag => `<option value="${esc(tag)}"></option>`).join('');
            reviewList(result.rows);
        }
        else {
            table('#products-table', ['商品 / SKU', '页面价格', '店铺', '操作'], result.rows.map((r, i) => [
                `<a href="https://item.jd.com/${esc(r.sku)}.html" target="_blank" rel="noreferrer">${esc(r.title || r.sku)}</a><div class="record-sub">${esc(r.sku)}</div>`,
                esc(listingFields(r).price) || '—', esc(r.shop) || '—', `<button class="detail-button" data-detail="products" data-index="${i}">详情</button>`
            ]), [1]);
        }
        renderPager('#' + kind + '-pager', result, s, () => loadRecords(kind));
    }
    catch (error) {
        if (request === s.request)
            toast(error.message, true);
    }
    finally {
        if (request === s.request)
            setBusy('#' + kind + '-table', false);
    }
}
function listingFields(row) {
    let detail = {};
    try {
        detail = JSON.parse(row.detail || '{}') || {};
    }
    catch { }
    const priceEmpty = !String(row.price ?? '').trim();
    const variantEmpty = !String(detail.selected_variant ?? '').trim();
    const delisted = detail.listing_status === '已下架' || row.price === '商品已下架' || detail.selected_variant === '商品已下架';
    const status = delisted ? '商品已下架' : null;
    return { detail, price: status ?? (priceEmpty ? null : row.price), variant: status ?? (variantEmpty ? null : detail.selected_variant) };
}
function detailValue(value) {
    if (Array.isArray(value))
        return value.map(detailValue).join('');
    const text = String(value ?? '');
    if (/^https?:\x2f\x2f/i.test(text))
        return `<a href="${esc(text)}" target="_blank" rel="noreferrer">${esc(text)}</a>`;
    return esc(text) || '—';
}
const reviewIconFiles = new Set([
    '5b7f9b7bn3ccd29ab.png', '78da30018004a708.png', '17fa37516a580e1e.png',
    '7021b7b91e5b4ff3.png', '904af42830e12750.png', 'eba279fffaf5a4dd.png', 'd9d3747bae39b392.png'
]);
function reviewImageLinks(values) {
    return values.filter(value => {
        const name = value.split(/[?#]/, 1)[0].split('/').pop().toLowerCase().replace(/\.(?:dpg|avif)$/, '');
        return !reviewIconFiles.has(name);
    });
}
function reviewMediaLinks(values, kind) {
    const linksOnly = values.filter(value => typeof value === 'string' && /^https?:\x2f\x2f/i.test(value));
    const urls = [...new Set(kind === 'image' ? reviewImageLinks(linksOnly) : linksOnly)];
    if (!urls.length)
        return '未采集到链接';
    const links = urls.map((url, index) => {
        if (kind === 'video') {
            const label = '视频 ' + (index + 1);
            return `<div class="detail-video"><video controls preload="none" playsinline aria-label="${label}" src="${esc(url)}"></video><a href="${esc(url)}" target="_blank" rel="noreferrer">打开${label}链接</a></div>`;
        }
        const label = esc('图片 ' + (index + 1));
        const preview = kind === 'image' ? `<img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '';
        return `<a href="${esc(url)}" target="_blank" rel="noreferrer">${preview}${label}</a>`;
    });
    return `<div class="detail-media-links">${links.join('')}</div>`;
}
function showDetail(kind, row) {
    const fields = [['商品 SKU', row.sku]];
    const reading = [];
    const section = (title, content) => reading.push(`<section class="detail-reading-section"><h3>${esc(title)}</h3><p>${detailValue(content)}</p></section>`);
    if (kind === 'products') {
        const { detail: d, price, variant } = listingFields(row);
        section('商品', row.title || row.sku);
        fields.push(['页面价格', price], ['所选规格', variant], ['店铺', row.shop], ['配送信息', d.delivery], ['促销信息', d.promotion], ['页面划线价', d.original_price], ['页面券后价', d.coupon_price], ...Object.entries(d.attributes || d.parameters || {}).filter(([name]) => !['店铺', '店铺名称', '商品编号'].includes(name)), ['首次发现', row.first_seen], ['最近采集', row.last_seen], ['商品链接', 'https://item.jd.com/' + row.sku + '.html']);
        const captured = Array.isArray(d.browser_capture?.media) ? d.browser_capture.media : [];
        const images = [...(d.images || []), ...captured.filter(item => item?.kind === 'image').map(item => item.url)];
        if (images.length)
            fields.push(['商品图片', images, 'image']);
    }
    else {
        section('买家正文', row.content);
        const photos = JSON.parse(row.images || '[]'), videos = JSON.parse(row.videos || '[]');
        const followups = JSON.parse(row.followups || '[]');
        if (followups.length)
            followups.forEach((item, index) => {
                const title = '追评 ' + (index + 1) + (item.time ? ' · ' + item.time : '');
                const media = item.images?.length || item.videos?.length
                    ? [item.images?.length ? reviewMediaLinks(item.images, 'image') : '', item.videos?.length ? reviewMediaLinks(item.videos, 'video') : ''].join('')
                    : '';
                reading.push(`<section class="detail-reading-section"><h3>${esc(title)}</h3><p>${detailValue(item.content)}</p>${media}</section>`);
            });
        else if (row.append_text)
            section('追评', row.append_text);
        if (row.seller_reply)
            section('商家回复', row.seller_reply);
        fields.push(['评分', row.rating == null ? '未知' : row.rating + ' 星'], ['评价时间', row.review_date], ['购买规格', row.variant], ['评论标签', row.tags, 'tags'], ['关联 SKU', row.reference_sku], ['平台评价 ID', row.platform_id], ['首次入库', row.first_seen], ['最近采集', row.last_seen], ['来源', row.source]);
        if (photos.length)
            fields.push(['评价图片', photos, 'image']);
        if (videos.length)
            fields.push(['评价视频', videos, 'video']);
    }
    $('#detail-title').textContent = kind === 'products' ? '商品详情' : '评价详情';
    $('#detail-reading').innerHTML = reading.join('');
    $('#detail-fields').innerHTML = fields.map(([label, value, kind]) => `<dt>${esc(label)}</dt><dd>${kind === 'tags' ? (reviewTagChips(value) || '未记录') : kind ? reviewMediaLinks(value, kind) : detailValue(value)}</dd>`).join('');
    $('#record-details').showModal();
}
document.body.addEventListener('click', e => { const b = e.target.closest('button'); if (!b)
    return; if (b.dataset.detail)
    showDetail(b.dataset.detail, recordState[b.dataset.detail].rows[b.dataset.index]); });
let searchTimer;
function search(kind) { clearTimeout(searchTimer); searchTimer = setTimeout(() => { recordState[kind].page = 1; loadRecords(kind); }, 250); }
document.querySelector('#product-search').oninput = e => { recordState.products.q = e.target.value; search('products'); };
document.querySelector('#review-search').oninput = e => { recordState.reviews.q = e.target.value; search('reviews'); };
document.querySelector('#review-rating').onchange = e => { recordState.reviews.rating = e.target.value; search('reviews'); };
document.querySelector('#review-rating').insertAdjacentHTML('afterend', `<select id="review-append" aria-label="追评范围" style="width:180px"><option value="">全部评价</option><option value="has">只看追评</option><option value="body">有追评正文</option><option value="tag">追评标签样本</option><option value="none">无追评记录</option></select><input id="review-tag" type="search" list="review-tag-options" placeholder="查找评论标签，如差评、果肉饱满" aria-label="评论标签"><datalist id="review-tag-options"></datalist><button id="clear-review-filters">重置</button>`);
document.querySelector('#review-search').placeholder = '搜索正文、追评、规格或标签';
document.querySelector('#review-append').onchange = e => { recordState.reviews.append = e.target.value; search('reviews'); };
document.querySelector('#review-tag').oninput = e => { recordState.reviews.tag = e.target.value; search('reviews'); };
document.querySelector('#clear-review-filters').onclick = () => { for (const id of ['review-search', 'review-rating', 'review-append', 'review-tag'])
    document.querySelector('#' + id).value = ''; Object.assign(recordState.reviews, { q: '', rating: '', append: '', tag: '', page: 1 }); loadRecords('reviews'); };
