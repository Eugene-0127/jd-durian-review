"""京东页面提取脚本。限定在可见的评价容器内。"""

PRODUCTS_JS = r"""() => {
 const clean=x=>(x||'').replace(/\s+/g,' ').trim();
 const pick=(e,sels)=>{for(const s of sels){const n=e.querySelector(s);if(n&&clean(n.textContent))return clean(n.getAttribute('title')||n.textContent);}return '';};
 const rows=new Map();
 const nodes=[...document.querySelectorAll('[data-sku],li.gl-item')];
 for(const card of nodes){
  const sku=card.getAttribute('data-sku');if(!/^\d{5,20}$/.test(sku||''))continue;
  const title=pick(card,['[class*="goods_title"]','.p-name em','.p-name a','[class*="productName"]','[class*="title"]','[class*="_text_"]']);
  if(!title)continue;
  const price=pick(card,['.p-price i','[class*="_price_"]','.p-price','[class*="Price"]']);
  const item={sku,title,price,shop:pick(card,['.p-shop a','[class*="shop"] [class*="name"]','[class*="_name_"]']),url:`https://item.jd.com/${sku}.html`};
  if(!rows.has(sku)||title.length>rows.get(sku).title.length)rows.set(sku,item);
 }
 if(!rows.size)for(const a of document.querySelectorAll('a[href*="item.jd.com/"]')){
  const m=a.href.match(/item\.jd\.com\/(\d+)\.html/);if(!m)continue;
  const title=clean(a.getAttribute('title')||a.textContent);if(!title)continue;
  const card=a.closest('li,[class*="goodsCard"],[class*="goods_item"],[class*="product"]')||a;
  if(!rows.has(m[1]))rows.set(m[1],{sku:m[1],title,price:pick(card,['.p-price','[class*="_price_"]']),shop:pick(card,['.p-shop','[class*="shop"]']),url:`https://item.jd.com/${m[1]}.html`});
 }
 return [...rows.values()];
}"""

DETAIL_JS = r"""() => {
 const clean=x=>(x||'').replace(/\s+/g,' ').trim();
 const pick=sels=>{for(const s of sels){const n=document.querySelector(s);if(n&&clean(n.textContent))return clean(n.textContent);}return '';};
 const attrs={};for(const n of document.querySelectorAll('#parameter2 li,.parameter2 li,.Ptable-item dl,.Ptable dl')){
  const k=n.querySelector('dt'); const v=n.querySelector('dd');
  if(k&&v){attrs[clean(k.textContent)]=clean(v.textContent);continue;}
  const t=clean(n.textContent);const p=t.indexOf('：');if(p>0)attrs[t.slice(0,p)]=t.slice(p+1);
 }
 const variants=[...document.querySelectorAll('#choose-attrs .item.selected,#choose-attrs .selected,[class*="sku"] [aria-checked="true"]')].map(x=>clean(x.textContent)).filter(Boolean);
 const images=[...document.querySelectorAll('#spec-img,#spec-list img,.preview-wrap img')].map(x=>x.currentSrc||x.src).filter(x=>/^https?:/.test(x));
 for(const n of document.querySelectorAll('.attrs .item,.attribute .list .item')){const k=n.querySelector('.name,.label,.key');const v=n.querySelector('.value');if(k&&v)attrs[clean(k.textContent)]=clean(v.textContent);}
 for(const n of document.querySelectorAll('.highlight-attrs .item')){const k=n.querySelector('.desc');const v=n.querySelector('.title');if(k&&v)attrs[clean(k.textContent)]=clean(v.getAttribute('title')||v.textContent);}
 return {title:pick(['.sku-title-name','.sku-name','[class*="itemName"]','[class*="productName"]'])||document.title.replace(/【行情.*$/,''),
  price:pick(['.page-right-price .product-price--main','.summary-price .price','.p-price .price','[class*="jd-price"]','[class*="summaryPrice"]']),
  shop:pick(['.top-shop-info .top-name','.name-goodshop','.shop-name','.J-hove-wrap .name','[class*="shop"] [class*="name"]']),
  detail:{attributes:attrs,parameter_text:clean(document.querySelector('.attrs')?.parentElement?.innerText),selected_variant:variants.join('；')||[...document.querySelectorAll('.specification-item-sku--selected')].map(e=>clean(e.textContent)).join('；'),images:[...new Set(images)],
   delivery:pick(['#store-prompt','#summary-stock','.store-selector .text','[class*="delivery"]']),
   promotion:pick(['#summary-promotion','.summary-promotion','[class*="promotion"]'])}};
}"""

DOM_REVIEWS_JS = r"""() => {
 const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
 const root = [...document.querySelectorAll('[class*="_rateListBox"],.jdc-page-overlay,#comment')].find(visible) || document;
 const cards=[...root.querySelectorAll('.jdc-pc-rate-card,.comment-item')].filter(visible);
 const appendSelector='.append-comment,[class*="after-comment"],[class*="afterComment"],[class*="appendComment"]';
 const replySelector='[data-seller-reply],[class*="sellerReply"],[class*="seller-reply"],[class*="comment-reply"]';
 const imageSelector='.pic-list img,.jdc-pc-rate-card-images img,.comment-img img,[data-review-media] img,img[src*="/shaidan/"],img[data-src*="/shaidan/"]';
 const videoSelector='video,video source,[data-video-url],[data-play-url],[data-video-src],a[href*=".mp4"],a[href*=".webm"],a[href*=".m3u8"]';
 const urls=values=>values.flatMap(value=>{
   if(!value)return [];
   try{
     const url=new URL(value,location.href);
     return /^https?:$/.test(url.protocol)?[url.href]:[];
   }catch{return [];}
 });
 const media=(root,excluded)=>({
   images:[...new Set([...root.querySelectorAll(imageSelector)].flatMap(img=>{
     if(img.closest(excluded+', [class*="avatar"],[class*="Avatar"],[class*="user-face"],img[alt="star" i]'))return [];
     const candidates=urls([img.getAttribute('data-lazy-img'),img.getAttribute('data-src'),img.currentSrc,img.src]);
     return candidates.filter(url=>!url.toLowerCase().includes('/5b7f9b7bn3ccd29ab.png')).slice(0,1);
   }))],
   videos:[...new Set([...root.querySelectorAll(videoSelector)].flatMap(el=>{
     if(el.closest(excluded))return [];
     return urls([el.currentSrc,el.src,el.getAttribute('data-src'),el.getAttribute('data-video-url'),
                  el.getAttribute('data-play-url'),el.getAttribute('data-video-src'),el.getAttribute('href')]);
   }))]
 });
 return cards.map(c=>{
  const text=s=>c.querySelector(s)?.textContent?.trim()||'';
  const body=text('.jdc-pc-rate-card-main-desc,.comment-con,[class*="rate-card-main-desc"]');
  const explicit=c.getAttribute('data-score');const stars=c.querySelectorAll('[class*="star-full"],[class*="star-on"]').length;
  // 页面用一张星星图表示评分（图片地址因星数不同），由 Python 端按地址或图片内容解析。
  const starImg=c.querySelector('img[alt="star"]');
  return {platform_id:c.getAttribute('data-comment-id')||c.getAttribute('data-guid')||c.getAttribute('data-id')||'',content:body,
    rating:explicit&&/^[1-5]$/.test(explicit)?Number(explicit):(stars>=1&&stars<=5?stars:null),
    star_image:starImg?(starImg.currentSrc||starImg.src||''):'',
    review_date:text('.comment-time,.order-info .date,.date.list,[class*="commentDate"]'),
    variant:text('.order-info,.rate-card-info .info,.info'),append_text:text('.append-comment,[class*="after-comment"]'),
    reference_sku:c.getAttribute('data-reference-sku')||c.getAttribute('data-purchased-sku')||'',...media(c,appendSelector+','+replySelector),
    followups:[...c.querySelectorAll(appendSelector)].filter(el=>!el.parentElement?.closest(appendSelector)).map(el=>({
      id:el.getAttribute('data-comment-id')||'',time:el.querySelector('time')?.textContent?.trim()||'',
      content:el.textContent.trim(),...media(el,replySelector)
    })),source:'dom'};
 }).filter(r=>r.content||r.followups.some(a=>a.content)||r.images.length||r.videos.length||r.followups.some(entry=>entry.images.length||entry.videos.length));
}"""

TAGS_JS = r"""root => {
 const rows = new Map();
 const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
 const core = /^(全部(?:评价)?|好评|中评|差评|追评|回头客|图\s*\/?\s*视频)$/;
 const countSuffix = /^(.*?)[\s（(]*(\d[\d.,]*(?:万|亿)?\+?)[）)]?$/;
 function add(el, name, count, structured = false) {
   const label = el?.textContent.trim();
   name = name?.trim();
   if (!label || !name || name.length > 40 || !visible(el)) return;
   if (!structured && !count && !core.test(name)) return;
   if (/^(商品评价|评价|查看全部评价|当前商品|最新|排序|展开|收起)$/.test(name)) return;
   if (/^全部(?:评价)?$/.test(name)) name = '全部';
   if (!rows.has(name) || (!rows.get(name).count && count))
     rows.set(name, {name, count, label});
 }
 for (const el of root.querySelectorAll('[class*="tag-name"],.item')) {
   const item = el.matches('.item');
   const count = item ? el.querySelector(':scope > .count') : el.parentElement.querySelector('[class*="tag-comment"],.count');
   const label = item ? el.querySelector(':scope > div:not(.count)') : el;
   add(label, label?.textContent, count?.textContent.trim() || '', !item);
 }
 const firstCard = [...root.querySelectorAll('.jdc-pc-rate-card,.comment-item')].find(visible);
 const boundary = firstCard?.getBoundingClientRect().top ?? root.getBoundingClientRect().bottom;
 for (const el of root.querySelectorAll('button,a,[role="button"],[role="tab"],[class*="tag-item"],[class*="tagItem"]')) {
   if (el.getBoundingClientRect().bottom > boundary + 5) continue;
   const text = el.textContent.trim();
   if (text.length > 55) continue;
   const match = text.match(countSuffix);
   add(el, match?.[1] || text, match?.[2] || '',
       el.matches('[class*="tag-item"],[class*="tagItem"]'));
 }
 return [...rows.values()];
}"""
