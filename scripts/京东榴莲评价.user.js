// ==UserScript==
// @name         京东平台榴莲数据采集与分析
// @namespace    local.jd.durian
// @version      2.8.0
// @description  先采商品详情和媒体，再逐个点击评价分类/口感标签；导出规格、图文视频、标签关联及词云语料。
// @match        https://*.jd.com/*
// @match        https://jd.com/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @grant        GM_download
// ==/UserScript==

(function () {
  'use strict';
  const KEY = 'jd_durian_v1';
  const delay = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => String(s || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  const get = () => {
    const s=GM_getValue(KEY, {running:false, rows:[], queue:[], index:0});
    s.products ||= {}; s.filterRuns ||= []; s.downloadResults ||= [];
    if(s.reviewMediaVersion!==2){
      for(const row of s.rows){
        for(const review of [row,...(row.append||[])]){
          if(Array.isArray(review.images))review.images=review.images.filter(url=>!isReviewIcon(url));
        }
      }
      s.reviewMediaVersion=2;
      GM_setValue(KEY,s);
    }
    return s;
  };
  const save = s => GM_setValue(KEY, s);
  let message = '打开榴莲店铺首页或商品列表，点击“采集本店”。';
  let captured = [], generation = 0;
  let activeFilter='全部';
  const currentSku = () => location.hostname === 'item.jd.com' ? location.pathname.match(/\/(\d+)\.html/)?.[1] : '';
  const token = () => new URLSearchParams(location.hash.slice(1)).get('durian_run');
  function parse(s) {
    try { return JSON.parse(s); } catch (_) {
      const m = String(s).trim().match(/^[\w.$]+\s*\(([\s\S]*)\)\s*;?$/);
      if (m) try { return JSON.parse(m[1]); } catch (_) {}
    }
    return null;
  }
  function starValue(value) {
    const text=String(value??'').trim();
    return text.match(/^([1-5])(?:\.0+)?$/)?.[1] ||
      text.match(/(?:^|[^\d.])([1-5])(?:\.0+)?\s*(?:颗?星|分|\/\s*5|out of 5)/i)?.[1] || '';
  }
  // 页面用星星图表示评分，图片文件名与星数的对应关系（与 star_rating.py 一致）。
  const STAR_IMAGE_SCORES={'17fa37516a580e1e.png':'1','7021b7b91e5b4ff3.png':'2','904af42830e12750.png':'3','eba279fffaf5a4dd.png':'4','d9d3747bae39b392.png':'5'};
  const REVIEW_ICON_FILES=new Set([...Object.keys(STAR_IMAGE_SCORES),'78da30018004a708.png','5b7f9b7bn3ccd29ab.png']);
  const reviewAttachmentSelector='.jdc-pc-rate-card-images,.pic-list,.comment-img,.comment-images,[class*="commentImage"],[class*="reviewImage"],[class*="rate-card-media"],[class*="comment-media"],[data-review-media]';
  function isReviewIcon(value) {
    const url=absoluteUrl(value);
    if(!url)return false;
    const name=new URL(url).pathname.split('/').pop().toLowerCase().replace(/\.(?:dpg|avif)$/,'');
    return REVIEW_ICON_FILES.has(name);
  }
  function starImageValue(root, excluded) {
    for(const img of root.querySelectorAll('img[alt="star"]')){
      if(excluded && img.closest(excluded)) continue;
      const name=String(img.getAttribute('src')||img.currentSrc||'').split('/').pop().split('?')[0];
      if(STAR_IMAGE_SCORES[name]) return STAR_IMAGE_SCORES[name];
    }
    return '';
  }
  function reviewTags(values) {
    return Array.isArray(values)?values.map(x=>typeof x==='string'?x:x?.tagName||x?.name||'')
      .map(x=>String(x).trim()).filter(Boolean):[];
  }
  function captureNetworkReview(c, wrapper) {
    const content=c?.commentData??c?.content;
    if(typeof content!=='string')return false;
    const variant=c.wareAttribute??c.productSpecifications;
    captured.push({
      sku:currentSku(),id:String(c.commentId||c.id||c.guid||c.cid||''),content,
      score:starValue(c.commentScore)||starValue(c.score)||starValue(c.star)||starValue(c.starLevel),
      time:c.commentDate||c.creationTime||c.creationDate||c.commentTime||'',
      referenceId:String(c.referenceId||c.skuId||''),
      categories:reviewTags(c.commentTags||c.reviewTags),
      sellerReply:typeof c.sellerReply==='string'?c.sellerReply:c.sellerReply?.content||'',
      spec:[typeof variant==='object'?JSON.stringify(variant):variant,c.productColor,c.productSize].filter(Boolean).join(' '),
      region:c.location||c.userProvince||'',source:'网络评价数据',
      ...reviewMedia(c,wrapper),
      append:normalizeAppend(c.afterComment||c.appendComment||c.afterUserComment||c.afterUserCommentVo||c.afterComments)
    });
    return true;
  }
  function walk(obj, depth = 0) {
    if (!obj || depth > 15) return;
    if (Array.isArray(obj)) { obj.forEach(x => walk(x, depth + 1)); return; }
    if (typeof obj !== 'object') return;
    const capturedComment=captureNetworkReview(obj.commentInfo,obj);
    for (const [k,v] of Object.entries(obj)) {
      if(k==='commentInfo'&&capturedComment)continue;
      if (['comments','commentList','evaluateList','wareComments'].includes(k) && Array.isArray(v)) {
        for(const entry of v)if(!captureNetworkReview(entry?.commentInfo||entry,entry?.commentInfo?entry:undefined))walk(entry,depth+1);
      } else if (v && typeof v === 'object') walk(v, depth + 1);
      else if (typeof v === 'string' && /^[\[{]/.test(v)) walk(parse(v), depth + 1);
    }
  }
  // 只监听当前京东页面实际收到的 JSON，不重放鉴权请求。
  if (currentSku()) try {
    const originalFetch = unsafeWindow.fetch;
    unsafeWindow.fetch = function (...args) {
      const epoch = generation;
      return originalFetch.apply(this,args).then(response => {
        try {
          const url = new URL(response.url, location.href);
          if (/(^|\.)jd\.com$/.test(url.hostname)) {
            response.clone().text().then(t => { if (epoch === generation) walk(parse(t)); }).catch(() => {});
          }
        } catch (_) {}
        return response;
      });
    };
    const send = unsafeWindow.XMLHttpRequest.prototype.send;
    unsafeWindow.XMLHttpRequest.prototype.send = function (...args) {
      const epoch = generation;
      this.addEventListener('load', () => {
        try {
          const host = new URL(this.responseURL).hostname;
          if (epoch === generation && /(^|\.)jd\.com$/.test(host)) {
            walk(this.responseType === 'json' ? this.response : parse(this.responseText));
          }
        } catch (_) {}
      }, {once:true});
      return send.apply(this,args);
    };
  } catch (_) { message = '网络监听不可用，将尝试读取页面已显示的评价。'; }

  function status(msg, total) {
    message = msg;
    const el = document.getElementById('durian-status');
    if (el) el.textContent = `${msg}\n已保存 ${total ?? get().rows.length} 条`;
    console.log('[榴莲采集]', msg);
  }
  function visible(el) { return !!(el && el.getClientRects().length); }
  function absoluteUrl(value) {
    if(typeof value!=='string'||!value.trim())return '';
    try {const url=new URL(value,location.href);return /^(https?:|blob:)$/.test(url.protocol)?url.href:'';}catch(_){return '';}
  }
  function networkMedia(records, containers, urlKeys) {
    const urls=records.flatMap(record=>containers.flatMap(key=>record?.[key]||[])).flatMap(item=>{
      if(typeof item==='string')return [absoluteUrl(item)];
      if(!item||typeof item!=='object')return [];
      return urlKeys.map(key=>absoluteUrl(item[key]));
    }).filter(url=>/^https?:/.test(url));
    return [...new Set(urls)];
  }
  function reviewMedia(comment, wrapper) {
    const records=[comment,wrapper];
    return {
      images:networkMedia(records,
        ['pictureInfoList','images','pictures','picList','imageList','pictureList','picURL','picUrl','imageUrl'],
        ['picURL','picUrl','imgUrl','imageUrl','bigImgUrl','originalUrl','mainUrl','url']).filter(url=>!isReviewIcon(url)),
      videos:networkMedia(records,
        ['videoInfoList','videos','videoList','videoInfo','videoUrl','playUrl'],
        ['videoUrl','videoURL','playUrl','playURL','mainUrl','url'])
    };
  }
  function normalizeAppend(value) {
    return (Array.isArray(value)?value:value?[value]:[]).filter(v=>v!=null).map(v=>({
      content:typeof v==='string'?v:String(v.afterCommentData||v.commentData||v.content||v.comment||''),
      id:typeof v==='object'?String(v.commentId||v.id||''):'',
      time:typeof v==='object'?v.commentDate||v.creationTime||v.commentTime||'':'',
      ...reviewMedia(v)
    }));
  }
  function mediaOf(root,review=false,excluded='') {
    const media=[];const seen=new Set();
    const add=(kind,value,evidence,element)=>{
      const url=absoluteUrl(value);
      if(!url||seen.has(kind+url))return;
      if(excluded&&element.closest(excluded))return;
      if(review&&kind==='image'){
        if(isReviewIcon(url))return;
        if(!element.closest(reviewAttachmentSelector)&&!/^https?:\/\/[^/]+\/shaidan\//i.test(url))return;
      }
      seen.add(kind+url);
      media.push({kind,url,evidence,downloadable:/^https?:/.test(url)});
    };
    for(const img of root.querySelectorAll('img')) {
      if(img.closest('[class*="avatar"],[class*="Avatar"],[class*="user-face"],[class*="userFace"]'))continue;
      if(review&&img.closest('img[alt="star" i],.comment-star,[class*="star-rating"],[class*="review-badge"],[class*="comment-badge"]'))continue;
      for(const attr of ['currentSrc','src','data-src','data-lazy-img','data-original','data-lazyload','data-lazy-src'])add('image',img[attr]||img.getAttribute(attr),'img.'+attr,img);
      for(const part of (img.getAttribute('srcset')||'').split(','))add('image',part.trim().split(/\s+/)[0],'img.srcset',img);
    }
    for(const video of root.querySelectorAll('video,source')){
      for(const url of [video.currentSrc,video.src,video.getAttribute('data-src')])
        add('video',url,'video/source.src',video);
      add('poster',video.poster||video.getAttribute('poster'),'video.poster',video);
    }
    for(const el of root.querySelectorAll('[data-video-url],[data-play-url],[data-video-src],a[href*=".mp4"],a[href*=".webm"],a[href*=".m3u8"]')){
      const url=el.getAttribute('data-video-url')||el.getAttribute('data-play-url')||el.getAttribute('data-video-src')||el.getAttribute('href');
      add('video',url,'observed video attribute',el);
    }
    for(const el of root.querySelectorAll('[style*="background"]')){
      const value=el.style.backgroundImage||'';
      for(const m of value.matchAll(/url\(["']?([^"')]+)["']?\)/g))add('image',m[1],'inline background-image',el);
    }
    return media;
  }
  function running(){const s=get();return s.running&&s.token===token();}
  function clickText(regex) {
    const el = [...document.querySelectorAll('a,button,li,span,div')].filter(e =>
      !e.closest('#durian-panel') && visible(e) && regex.test(e.textContent.trim()))
      .sort((a,b)=>a.children.length-b.children.length)[0];
    if (el) { el.click(); return true; }
    return false;
  }
  function detailRoot() {
    const known=[...document.querySelectorAll('#detail, #product-detail, .detail-content, [class*="productDetail"], [class*="product-detail"]')]
      .find(e=>/商品编号|贮存条件|原产地/.test(e.textContent));
    if(known)return {root:known,scope:'商品详情容器'};
    const headings=[...document.querySelectorAll('h2,h3,h4,div,span')].filter(e=>
      e.children.length<2&&e.textContent.trim()==='商品详情'&&!e.closest('#durian-panel'));
    for(const heading of headings)for(let e=heading.parentElement,i=0;e&&e!==document.body&&i<8;e=e.parentElement,i++){
      if(/商品编号/.test(e.textContent)&&/品牌|原产地|贮存条件/.test(e.textContent))return {root:e,scope:'以商品详情标题定位的容器'};
    }
    return {root:document.querySelector('main')||document.body,scope:'未定位详情容器，回退商品页面；可能包含推荐区'};
  }
  function parameterPairs(root) {
    const pairs={};
    const labels=['品种','原产地','产地','贮存条件','储存条件','品牌','店铺','商品编号','货号','包装清单','净含量','规格','保质期','商品名称','配送方式','销售单位','等级','包装形式'];
    const leaves=[...root.querySelectorAll('span,div,dt,dd,th,td,li')].filter(e=>e.children.length===0);
    for(const el of leaves){
      const value=el.textContent.trim();
      const colon=value.match(/^([^：:]{1,20})[：:]\s*(.+)$/s);
      if(colon)pairs[colon[1].trim()]=colon[2].trim();
      const key=value.replace(/[：:]$/,'');
      if(!labels.includes(key))continue;
      let parent=el.parentElement;
      for(let depth=0;parent&&parent!==root&&depth<3;parent=parent.parentElement,depth++){
        const tokens=[...parent.querySelectorAll('span,div,dt,dd,th,td,li')].filter(e=>e.children.length===0).map(e=>e.textContent.trim()).filter(Boolean);
        const index=tokens.findIndex(t=>t.replace(/[：:]$/,'')===key);
        // 详情顶部卡片是“值在上，标签在下”，表格通常是“标签在前，值在后”。
        let candidate=index>=0?tokens[index+1]:'';
        if(!candidate||labels.includes(candidate))candidate=index>0?tokens[index-1]:'';
        if(candidate&&candidate!==key&&!labels.includes(candidate)&&candidate.length<500){pairs[key]=candidate;break;}
      }
    }
    for(const row of root.querySelectorAll('tr,dl')){
      const cells=[...row.querySelectorAll('th,td,dt,dd')].map(e=>e.textContent.trim()).filter(Boolean);
      for(let i=0;i+1<cells.length;i+=2)if(cells[i].length<30)pairs[cells[i].replace(/[：:]$/,'')]=cells[i+1];
    }
    return pairs;
  }
  function shopName(value) {
    const text=String(value||'').trim();
    return text.length<=100&&!/^(?:[\d\s]+|店铺|店铺名称|进店|进入店铺|联系客服|关注店铺|商品编号|货号)$/.test(text)?text:'';
  }
  function readShop(detailText, listed, previous) {
    const selectors='[data-shop-name],#shop-info .name a,.J-hove-wrap .name a,.popbox .mt h3 a,.shop-name,.shopName,[class*="shop-name--"]';
    for(const node of document.querySelectorAll(selectors)){
      if(!visible(node))continue;
      const name=shopName(node.getAttribute('data-shop-name')||node.textContent);
      if(name)return name;
    }
    const lines=detailText.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    for(const [index,line] of lines.entries()){
      const match=/^(?:店铺|店铺名称)(?:[：:]\s*(.*))?$/.exec(line);
      if(!match)continue;
      const name=shopName(match[1]||lines[index+1]);
      if(name&&/店|京东|官方|自营/.test(name))return name;
    }
    return shopName(listed)||shopName(previous);
  }
  function snapshotHtml(root) {
    const copy=root.cloneNode(true);
    copy.querySelectorAll('script,style,iframe,form,input,button,#durian-panel').forEach(e=>e.remove());
    for(const e of copy.querySelectorAll('*'))for(const a of [...e.attributes])if(/^on/i.test(a.name)||/^(javascript:)/i.test(a.value))e.removeAttribute(a.name);
    for(const img of copy.querySelectorAll('img')){const url=absoluteUrl(img.getAttribute('data-src')||img.getAttribute('data-lazy-img')||img.getAttribute('src'));if(url)img.setAttribute('src',url);}
    return copy.outerHTML;
  }
  function isProductDelisted() {
    const notices=document.querySelectorAll('div,span,p,strong,[role="status"],[role="alert"]');
    const delisted=/^商品已下架[。！!]?$/;
    return [...notices].some(el=>delisted.test(el.textContent.trim())&&visible(el)
      &&delisted.test(el.innerText?.trim()));
  }
  function readOffer(title, delisted=isProductDelisted()) {
    const text=selector=>[...document.querySelectorAll(selector)].filter(visible)
      .map(el=>el.textContent.trim()).filter(Boolean);
    const price=selector=>text(selector).map(value=>value.match(
      /^(?:[^\d]{0,10})\s*[￥¥]?\s*(\d[\d,]*(?:\.\d{1,2})?)(?:\s*元)?$/)?.[1]).find(Boolean)||'';
    const selectedVariant=text('.specification-item-sku--selected,#choose-attrs .selected,[class*="specification-item"][aria-checked="true"]').join('；');
    const deliveryRegion=text('#store-selector .text,.store-selector .text,[class*="address-selector"] [class*="address-text"]')[0]||'';
    return {
      price:delisted?'商品已下架':price('.page-right-price .product-price--main,.summary-price .price,.p-price .price,[data-price-type="current"]'),
      originalPrice:delisted?'':price('.page-right-price del,[class*="original-price"],[data-price-type="original"]'),
      couponPrice:delisted?'':price('.page-right-price [class*="coupon-price"],[data-price-type="coupon"]'),
      selectedVariant:delisted?'商品已下架':selectedVariant, deliveryRegion,
      delivery:text('#store-prompt,#summary-stock,[class*="delivery-info"]')[0]||'',
      promotion:text('#summary-promotion,.summary-promotion,[class*="promotion-info"]')[0]||''
    };
  }
  function offerHistory(previous, offer, capturedAt) {
    const observations=Array.isArray(previous.priceHistory)?previous.priceHistory.slice():[];
    if(!observations.length&&previous.price&&previous.capturedAt){
      const keys=['price','originalPrice','couponPrice','selectedVariant','deliveryRegion','delivery','promotion','capturedAt'];
      observations.push(Object.fromEntries(keys.map(key=>[key,previous[key]])));
    }
    observations.push({...offer,capturedAt});
    return observations;
  }
  async function collectDetails() {
    status('先读取商品详情、参数和媒体……');
    if(reviewDialogs().length){
      if(get().products[currentSku()]?.capturedAt)return true;
      status('请先关闭评价弹窗，再点击继续；需要先采集商品详情。');return false;
    }
    const delisted=isProductDelisted();
    clickText(/^商品详情$/);await delay(2500);
    let {root,scope}=detailRoot();
    const loadedMedia=new Map();let detailEndReached=false;
    for(let i=0;i<Math.min(get().detailScrolls||30,100);i++){
      if(!running())return false;
      for(const m of mediaOf(root))loadedMedia.set(m.kind+m.url,m);
      const rect=root.getBoundingClientRect();
      window.scrollBy(0,Math.max(600,window.innerHeight*0.8));await delay(800);
      if(rect.bottom<window.innerHeight&&i>1){detailEndReached=true;break;}
    }
    ({root,scope}=detailRoot());
    const pairs=parameterPairs(root),state=get(),sku=currentSku();
    const offer=readOffer(document.title,delisted||isProductDelisted());
    const previous=state.products[sku]||{};
    const gallery=[...document.querySelectorAll('[class*="preview"], [class*="gallery"], [class*="Gallery"], #spec-n1')].flatMap(element=>mediaOf(element));
    const media=[...new Map([...loadedMedia.values(),...mediaOf(root),...gallery].map(m=>[m.kind+m.url,m])).values()];
    const detailText=root.innerText||root.textContent;
    const shop=readShop(detailText,state.queue[state.index]?.shop,previous.shop);
    if(shop)pairs['店铺']=shop;
    else delete pairs['店铺'];
    const capturedAt=new Date().toISOString();
    state.products[sku]={...previous,...offer,sku,title:document.title,url:location.origin+location.pathname,shop,
      variety:pairs['品种']||'',origin:pairs['原产地']||pairs['产地']||'',storage:pairs['贮存条件']||pairs['储存条件']||'',brand:pairs['品牌']||'',
      parameters:pairs,detailText,detailHtml:snapshotHtml(root),media,detailScope:scope,detailEndReached,
      reviewTotalDisplay:document.body.textContent.match(/买家评价\s*[（(]([^）)]+)[）)]/)?.[1]||previous.reviewTotalDisplay||'',
      capturedAt,priceHistory:offerHistory(previous,offer,capturedAt),
      completeness:'仅页面实际加载的信息；图片中的文字保留为图片，未做OCR；隐藏/不可访问视频不保证可得'};
    save(state);return true;
  }
  const reviewHeading=/^(商品评价|全部评价)(?:\s*[（(][^）)]*[）)])?$/;
  function reviewDialogs() {
    for (const selector of ['[class*="_rateListBox"]', '.jdc-page-overlay', '#comment']) {
      const panel = [...document.querySelectorAll(selector)].find(el =>
        visible(el) && el.querySelector('.jdc-pc-rate-card,.comment-item,[class*="tag-name"]'));
      if (panel) return [panel];
    }
    const roots=new Set();
    const headings=[...document.querySelectorAll('div,span,h2,h3,h4')].filter(e=>
      !e.closest('#durian-panel')&&e.children.length<2&&reviewHeading.test(e.textContent.trim())&&visible(e));
    for(const heading of headings){
      const dialog=heading.closest('dialog[open],[role="dialog"],[aria-modal="true"]');
      if(dialog&&visible(dialog)){roots.add(dialog);continue;}
      if(!heading.textContent.trim().startsWith('商品评价')&&!heading.matches('h2,h3,h4,[role="heading"]'))continue;
      for(let root=heading.parentElement,i=0;root&&root!==document.body&&i<8;root=root.parentElement,i++){
        const rect=root.getBoundingClientRect();
        if(rect.width>350&&rect.height>250&&(/[*＊]{2,}/.test(root.textContent)||/图\s*\/\s*视频|回头客/.test(root.textContent))){roots.add(root);break;}
      }
    }
    return [...roots];
  }
  function isReviewMetadata(value) {
    return /^(?:\d{4}-)?\d{2}-\d{2}(?:\s|$)/.test(value)||
      (/^(?:【|\[)/.test(value)&&!/[，。！!?]/.test(value))||
      (/\d+(?:\.\d+)?\s*(?:斤|公斤|千克|kg|克)/i.test(value)&&!/[，。！!?]/.test(value)&&/单果|净\d|净重|包\d|房|【/.test(value));
  }
  function modernReviewRoots(dialogs=reviewDialogs()) {
    const scopes = dialogs.length ? dialogs : [...document.querySelectorAll('[role="dialog"], [class*="comment-list"], [class*="commentList"], [class*="review-list"], [class*="reviewList"]')];
    for (const h of dialogs.length ? [] : document.querySelectorAll('h2,h3,h4,div,span')) {
      if(h.closest('#durian-panel')||h.children.length>=3||!/^买家评价\s*[（(]/.test(h.textContent.trim()))continue;
      let root = h;
      for (let level=0; root && level<7; level++,root=root.parentElement) {
        if (/[*＊]{2,}/.test(root.textContent) && root.textContent.length>50) { scopes.push(root); break; }
      }
    }
    const cards = scopes.flatMap(scope => [...scope.querySelectorAll('.jdc-pc-rate-card')]).filter(visible);
    if (cards.length) return [...new Set(cards)];
    const roots = new Set();
    for (const scope of scopes) {
      const names = [...scope.querySelectorAll('span,div,a,p')].filter(e =>
        e.children.length<2 && /^[^\s]{0,15}[*＊]{2,}[^\s]{0,15}$/.test(e.textContent.trim()));
      for (const name of names) {
        let root=name.parentElement;
        for (let level=0;root && root!==document.body && level<7;level++,root=root.parentElement) {
          if (modernContent(root)||(/(?:\d{4}-)?\d{2}-\d{2}/.test(root.textContent)&&mediaOf(root,true).length)) { roots.add(root); break; }
        }
      }
      for (const root of scope.querySelectorAll('[class*="comment-item"], [class*="commentItem"], [class*="review-item"], [class*="reviewItem"]')) roots.add(root);
    }
    return [...roots];
  }
  const appendSelector='[class*="append"],[class*="Append"],[class*="after-comment"],[class*="afterComment"]';
  const replySelector='[class*="sellerReply"],[class*="seller-reply"],[class*="merchantReply"],[class*="merchant-reply"],[class*="comment-reply"],[data-seller-reply]';
  function splitReviewText(text) {
    const marker=/\n[ \t]*(?:商家[ \t]*\n|(?:商家|店铺|卖家)回复[：: \t]*)(?:\n)?/.exec(text);
    return marker?[text.slice(0,marker.index).trim(),text.slice(marker.index+marker[0].length).trim()]:[text,''];
  }
  function modernContent(root, buyerOnly=false) {
    const parts=[];
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let node;
    while ((node=walker.nextNode())) {
      const value=node.textContent.trim();
      if (!value || node.parentElement?.closest('button,script,style,#durian-panel')) continue;
      if (buyerOnly&&node.parentElement?.closest(appendSelector+','+replySelector))continue;
      if ((value.match(/[\u4e00-\u9fff]/g)||[]).length<2 || value.length>4000) continue;
      if (isReviewMetadata(value)) continue;
      if (/[*＊]{2,}/.test(value)&&value.length<40)continue;
      if (/^(买家评价|大家评|全部评价|查看全部|超\d+%|购买规格|已购|颜色分类|商品型号|超赞$|回复$|追评$|收起$|展开$|最新$|当前商品$|该店铺购买|京东鼓励真实)/.test(value)) continue;
      if (!parts.includes(value)) parts.push(value);
    }
    return parts.join('\n');
  }
  function modernMetadata(root, content) {
    const parts=[];
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let node;
    while((node=walker.nextNode())){
      const value=node.textContent.trim();
      if(value&&!content.includes(value)&&isReviewMetadata(value))parts.push(value);
    }
    const raw=parts.join(' ');
    const dates=/(?:\d{4}-)?\d{2}-\d{2}(?:[T\s]+\d{2}:\d{2}(?::\d{2})?)?/;
    const explicitTime=root.getAttribute('data-comment-date')||root.querySelector('time[datetime]')?.dateTime||'';
    const time=explicitTime.match(dates)?.[0]||raw.match(dates)?.[0]||'';
    const stars='[data-score],[data-rating],[data-star], [aria-label*="星"], [title*="星"],.comment-star,[class*="star-rating"]';
    const score=[root,...root.querySelectorAll(stars)].map(el=>{
      if(el.closest(appendSelector+','+replySelector))return '';
      return ['data-score','data-rating','data-star','aria-label','title'].map(attr=>starValue(el.getAttribute(attr))).find(Boolean)||
        String(el.className).match(/(?:^|\s)(?:star|rating)[-_]?([1-5])(?:\s|$)/i)?.[1]||'';
    }).find(Boolean)||starImageValue(root, appendSelector+','+replySelector);
    return {time,spec:root.getAttribute('data-purchase-spec')||raw.replace(dates,'').trim(),score};
  }
  function domReviews(dialogs=reviewDialogs()) {
    const mediaFields=(root,excluded=replySelector)=>{
      const media=mediaOf(root,true,excluded);
      return Object.fromEntries(['image','video'].map(kind=>[kind+'s',media.filter(m=>m.kind===kind&&m.downloadable).map(m=>m.url)]));
    };
    const followups=root=>[...root.querySelectorAll(appendSelector)].map(el=>{
      const content=modernContent(el);
      return {id:el.getAttribute('data-comment-id')||'',content,time:modernMetadata(el,content).time,...mediaFields(el)};
    }).filter(a=>a.content||a.images.length||a.videos.length);
    const classic = [...(dialogs[0] || document).querySelectorAll('.comment-item')].filter(visible).map(c => {
      const star = c.querySelector('.comment-star');
      const reply=c.querySelector(replySelector);
      const append=followups(c);
      return {sku:currentSku(), id:c.getAttribute('data-comment-id')||c.getAttribute('data-guid') || c.getAttribute('data-id') || '',
        referenceId:c.getAttribute('data-reference-sku')||c.getAttribute('data-purchased-sku')||'',
        content:c.querySelector('.comment-con')?.textContent?.trim() || '',
        score:modernMetadata(c,'').score||star?.className?.match(/star([1-5])/)?.[1]||'',
        sellerReply:reply?.textContent.trim()||'',
        time:c.querySelector('.order-info')?.textContent?.match(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/)?.[0] || '',
        spec:c.querySelector('.order-info')?.textContent?.trim() || '', region:'', source:'页面可见文本',
        ...mediaFields(c,appendSelector+','+replySelector),append};
    }).filter(r => r.content||r.images.length||r.videos.length||r.append.length);
    if (classic.length) return classic;
    const seen=new Set();
    return modernReviewRoots(dialogs).map(root=>{
      const body = root.querySelector('.jdc-pc-rate-card-main-desc,[class*="rate-card-main-desc"]');
      const [content,reply]=splitReviewText(body?.textContent.trim() || modernContent(root,true));
      const append=followups(root);
      return {sku:currentSku(),id:root.getAttribute('data-comment-id')||root.getAttribute('data-guid')||root.getAttribute('data-id')||'',
        referenceId:root.getAttribute('data-reference-sku')||root.getAttribute('data-purchased-sku')||'',
        sellerReply:root.querySelector(replySelector)?.textContent.trim()||reply,
        categories:reviewTags([...root.querySelectorAll('[data-comment-tag],[data-review-tag]')]
          .map(e=>e.getAttribute('data-comment-tag')||e.getAttribute('data-review-tag')||e.textContent)),
        content,...modernMetadata(root,content),region:'',source:'新版页面可见评价（未提供评分/规格则留空）',
        ...mediaFields(root,appendSelector+','+replySelector),append};
    }).filter(r=>{
      if(!r.content&&!r.images.length&&!r.videos.length&&!r.append.length)return false;
      const signature=[r.id,r.content,r.time,r.spec,...r.images,...r.videos].join('|');
      if(seen.has(signature))return false;seen.add(signature);return true;
    });
  }
  function reviewCategories(row) {
    const tags = new Set(reviewTags(row.categories));
    const hasMedia = [row, ...(row.append || [])].some(part =>
      part.images?.some(url => url && !isReviewIcon(url)) || part.videos?.some(Boolean));
    if (hasMedia) tags.add('图/视频');
    return [...tags];
  }
  function platformReviews(rows) {
    return rows.map(row => ({...row, categories: reviewCategories(row)}))
      .filter(row => row.categories.some(tag =>
        !['全部', '全部评价', '浏览器导入'].includes(tag) && !tag.startsWith('页面')));
  }
  function mergeReviewRows(rows, incoming, sku, filter, sampled = new Set(), limit = 0) {
    let count=0, gained=0, changed=false;
    const ids=new Map(),texts=new Map(),positions=new Map(),observed=new Set();
    const index=(r,position)=>{
      positions.set(r,position);
      if(r.id)ids.set(r.id,r);
      const key=norm(splitReviewText(r.content)[0]);
      if(!texts.has(key))texts.set(key,[]);
      texts.get(key).push(r);
    };
    rows.forEach((row,position)=>{
      if(row.sku!==sku)return;
      index(row,position);
      if(row.categories?.includes(filter))count++;
    });
    const set=(row,key,value)=>{if(row[key]!==value){row[key]=value;changed=true;}};
    const mergeList=(row,key,values,identity=value=>value)=>{
      if(!values?.length)return;
      const combined=[...new Map([...(row[key]||[]),...values].map(v=>[identity(v),v])).values()];
      if(combined.length!==row[key]?.length) set(row,key,combined);
    };
    const day=value=>String(value||'').match(/^(?:(\d{4})-)?(\d{2}-\d{2})/);
    for(const row of incoming){
      row.categories = reviewCategories(row);
      const key=norm(splitReviewText(row.content)[0]), date=day(row.time);
      const candidates=(texts.get(key)||[]).filter(r=>{
        if(r.id&&row.id)return r.id===row.id;
        // Missing IDs cannot override conflicting purchase or media evidence.
        if (r.time!==row.time || r.spec!==row.spec || r.content!==row.content) return false;
        if (r.score && row.score && String(r.score)!==String(row.score)) return false;
        if (r.referenceId && row.referenceId && r.referenceId!==row.referenceId) return false;
        const files = v => JSON.stringify([...(v.images||[]),...(v.videos||[])].sort());
        if (files(r)!==files(row)) return false;
        if (!r.id && !row.id) return true;
        return !!(row.images?.length || row.videos?.length ||
          (key.length>=12 && row.spec && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/.test(row.time)));
      });
      const prior=ids.get(row.id)||(candidates.length===1?candidates[0]:undefined);
      const position = prior ? positions.get(prior) : rows.length;
      if(limit>0 && sampled.size>=limit && !sampled.has(position))continue;
      sampled.add(position);
      if(prior){
        observed.add(positions.get(prior));
        const [cleaned,reply]=splitReviewText(prior.content);
        if(cleaned!==prior.content)set(prior,'content',cleaned);
        if(row.sellerReply||reply)set(prior,'sellerReply',row.sellerReply||reply);
        for(const field of ['id','time','score','spec','region','title','shop','referenceId'])
          if(row[field]!==''&&row[field]!=null&&(field!=='time'||!day(prior.time)?.[1]||date?.[1]))set(prior,field,row[field]);
        for(const key of ['images','videos'])mergeList(prior,key,row[key]);
        mergeList(prior,'append',row.append,value=>JSON.stringify(value));
        mergeList(prior,'sources',[...(!prior.sources ? [prior.source] : []),row.source].filter(Boolean));
        if(!prior.categories?.includes(filter))gained++;
        mergeList(prior,'categories',[filter,...(row.categories||[])]);
        if(prior.id)ids.set(prior.id,prior);
      }else{
        row.categories=[...new Set([filter,...(row.categories||[])])];row.sources=[row.source];row.images||=[];row.videos||=[];row.append||=[];
        observed.add(rows.length);index(row,rows.length);rows.push(row);gained++;changed=true;
      }
    }
    return {count:count+gained,gained,changed,observed};
  }
  function flush(sampled,limit) {
    const state = get();
    if (!state.running || state.token !== token()) return null;
    const sku = currentSku();
    const network = captured.filter(r => r.sku === sku);
    const dialogs = reviewDialogs(), rows = [...network,...domReviews(dialogs)];
    for (const row of rows) {
      row.title = document.title;
      row.shop = state.products[sku]?.shop||state.queue[state.index]?.shop || '';
    }
    const result=mergeReviewRows(state.rows,rows,sku,activeFilter,sampled,limit);
    captured=[];
    if(result.changed)save(state);
    return {...result,readable:rows.length>0,total:state.rows.length,dialog:dialogs[0]};
  }
  function goNext() {
    const state = get();
    if (!state.running || state.token !== token()) return;
    state.index++; save(state);
    if (state.index >= state.queue.length) {
      state.running = false; save(state);
      status('本轮采集结束，可导出CSV/JSON。仅包含页面成功读取的评价，不代表全部历史评价。');
    } else location.assign(state.queue[state.index].url + '#durian_run=' + state.token);
  }
  function filterLabel(display) {
    const compact=display.trim().replace(/\s+/g,'');
    const m=compact.match(/^(.*?)[（(](\d[\d,.]*万?\+?)[）)]$/)||compact.match(/^(.*?)(\d[\d,.]*万?\+?)$/);
    const name=m?.[1]||compact;
    return {name:/^全部(?:评价)?$/.test(name)?'全部':name,count:m?.[2]||''};
  }
  function filterButtons() {
    const dialogs=reviewDialogs(), dialog=dialogs[0];if(!dialog)return [];
    let scope=dialog;
    const title=[...dialog.querySelectorAll('h2,h3,h4,div,span')].find(e=>e.children.length<2&&reviewHeading.test(e.textContent.trim()));
    if(title)for(let e=title.parentElement;e&&e!==dialog;e=e.parentElement){
      if(/图\s*\/\s*视频|回头客/.test(e.textContent)&&!/[*＊]{2,}/.test(e.textContent)){scope=e;break;}
    }
    const first=modernReviewRoots(dialogs)[0];
    const rect=dialog.getBoundingClientRect();
    const boundary=first?Math.max(first.getBoundingClientRect().top,rect.top+240):rect.bottom;
    const result=new Map();
    // Prefer separate label and count nodes, including tags with no count.
    for (const el of dialog.querySelectorAll('[class*="tag-name"],.item,[class*="tag-item"],[class*="tagItem"],[role="tab"],[role="button"]')) {
      if (!visible(el) || el.closest('.jdc-pc-rate-card,.comment-item,#durian-panel')) continue;
      const item = el.matches('.item');
      const label = item ? el.querySelector(':scope > div:not(.count)') : el;
      const counter = item ? el.querySelector(':scope > .count') :
        el.parentElement.querySelector(':scope > [class*="tag-comment"],:scope > .count');
      if (!label || (item && !counter)) continue;
      if (el.querySelector('[class*="tag-name"]')) continue;
      const display = label.textContent.trim();
      if (!display || display.length > 55) continue;
      const parsed = filterLabel(display);
      const name = counter ? display : parsed.name;
      const count = counter?.textContent.trim() || parsed.count;
      if (!name || /^(商品评价|最新|当前商品|回复|关闭|收起|展开|查看全部评价)$/.test(name)) continue;
      const isCore = /^(全部|图\/视频|图视频|追评|回头客|好评|中评|差评)$/.test(name);
      if (!count && !isCore && !el.matches('[class*="tag-name"],[class*="tag-item"],[class*="tagItem"]')) continue;
      result.set(name, {name, display, count, type:isCore?'分类':'口感/平台标签', element:label});
    }
    const structured = new Set(result.keys());
    for(const e of scope.querySelectorAll('button,a,div,span,li')){
      if (e.closest('.jdc-pc-rate-card,.comment-item,#durian-panel')) continue;
      const display=e.textContent.trim();
      if(!visible(e)||e.children.length>2||!display||display.length>38||(scope===dialog&&e.getBoundingClientRect().bottom>boundary+5))continue;
      const {name,count:shownCount}=filterLabel(display);
      if (structured.has(name)) continue;
      if(e===title||/^(商品评价|最新|当前商品|京东|回复|关闭|收起|展开)$/.test(name)||name.length<2||/^\d/.test(name))continue;
      const isCore=/^(全部|图\/视频|图视频|追评|回头客|好评|中评|差评)$/.test(name);
      const count=shownCount||
        (name==='全部'?get().products[currentSku()]?.reviewTotalDisplay||'':'');
      if(!isCore&&!count)continue;
      if(!result.has(name)||(count&&!result.get(name).count)||(!!count===!!result.get(name).count&&e.textContent.length<result.get(name).element.textContent.length))
        result.set(name,{name,display,count,type:isCore?'分类':'口感/平台标签',element:e});
    }
    return [...result.values()];
  }
  function filterSelected(e){
    if(!e)return false;
    for (let node=e, depth=0; node && depth<4; node=node.parentElement, depth++) {
      if (node.matches('[role="dialog"],[class*="_rateListBox"],.jdc-page-overlay,#comment')) break;
      if (node.matches('[aria-selected="true"],[aria-pressed="true"],[aria-checked="true"],[data-active="true"]') ||
          /(^|[-_\s])(active|selected|checked)([-_\s]|$)/i.test(node.className)) return true;
      if (node.matches('[aria-selected="false"],[aria-pressed="false"],[aria-checked="false"],[data-active="false"]')) return false;
    }
    const style=getComputedStyle(e),rgb=style.color.match(/\d+/g)?.map(Number)||[];
    const bg=style.backgroundColor.match(/\d+/g)?.map(Number)||[];
    return (rgb.length>=3&&rgb[0]>rgb[1]+60&&rgb[0]>rgb[2]+40)||
      (bg.length>=3&&bg[0]>bg[1]+12&&bg[0]>bg[2]+12);
  }
  async function chooseFilter(name){
    for(const scroll of reviewScrollers())scroll.scrollTop=0;
    await delay(700);
    const button=filterButtons().find(f=>f.name===name)?.element;
    if(!button)return false;
    generation++;captured=[];
    if (!filterSelected(button)) button.click();
    await delay(3500);
    for(let i=0;i<8;i++){
      if(!running())return false;
      const current=filterButtons().find(f=>f.name===name)?.element;
      if(current&&filterSelected(current))return true;
      await delay(700);
    }
    return false;
  }
  function reviewScrollers(dialog=reviewDialogs()[0]){
    return dialog?[dialog,...dialog.querySelectorAll('*')].filter(e=>e.clientHeight>80&&e.scrollHeight>e.clientHeight+30&&/auto|scroll/.test(getComputedStyle(e).overflowY)):[];
  }
  async function loadMoreReviews(dialog,scrollers){
    if(!dialog)return false;
    const next=[...dialog.querySelectorAll('a,button,div,span')].find(e=>visible(e)&&e.children.length<2&&
      /^(加载更多|更多评价|下一页)$/.test(e.textContent.trim())&&!String(e.className).includes('disabled'));
    if(next){generation++;captured=[];next.click();await delay(4000);return true;}
    if(!scrollers.length)return false;
    // 分屏前进，避免虚拟列表跳到底部时漏掉中间未渲染的评价。
    for(const scroll of scrollers){scroll.scrollTop+=Math.max(200,scroll.clientHeight*0.8);scroll.dispatchEvent(new Event('scroll',{bubbles:true}));}
    await delay(4000);return true;
  }
  async function expandReviewText(){
    let clicked=0;
    for(const root of modernReviewRoots())for(const e of root.querySelectorAll('button,a,span,div')){
      if(clicked>=10)return;
      if(visible(e)&&e.children.length<2&&/^(展开|展开全文|展开追评)$/.test(e.textContent.trim())){e.click();clicked++;await delay(150);}
    }
  }
  function categoryCount(name){return get().rows.filter(r=>r.sku===currentSku()&&(r.categories||[]).includes(name)).length;}
  function recordFilterRun(run){const s=get();s.filterRuns.push({sku:currentSku(),...run,time:new Date().toISOString()});save(s);}
  async function collectProduct() {
    let state = get();
    if (!state.running || !token() || state.token !== token() || !currentSku()) return;
    if (!state.queue[state.index]?.url.includes('/' + currentSku() + '.html')) return;
    status(`商品 ${state.index+1}/${state.queue.length}：商品详情 → 分类评价`);
    await delay(3500);
    if(!await collectDetails())return;
    if(!running())return;
    if(!reviewDialogs().length){
      clickText(/^大家评$/);
      status('请在京东商品页的「大家评」区域手动点击「全部评价」。弹窗打开后，在油猴「采集」页点击「继续当前商品」。');
      return;
    }
    await delay(2500);
    const filters=filterButtons().sort((a,b) => Number(a.name==='全部') - Number(b.name==='全部'));
    const s=get();s.products[currentSku()].tags=filters.map(({element,...f})=>f);save(s);
    if(!filters.length){status('未识别弹窗分类按钮，已暂停，请导出诊断。');return;}
    for(const filter of filters){
      if(!running())return;
      status(`商品 ${state.index+1}/${state.queue.length}：切换分类【${filter.name}】`);
      if(!await chooseFilter(filter.name)){
        recordFilterRun({filter:filter.name,displayCount:filter.count,sampleCount:0,
          status:'分类切换未确认，未赋予标签'});continue;
      }
      activeFilter=filter.name;
      let idle=0,reason='达到用户设置的加载轮数上限',readable=false;
      const sampled=new Set();
      const record=(status,reason)=>recordFilterRun({filter:filter.name,displayCount:filter.count,
        status,reason,count:categoryCount(filter.name),sampleCount:sampled.size});
      for(let round=0;state.pages===0||round<state.pages;round++){
        if(!running()){record('已停止','用户停止或任务已暂停');return;}
        await expandReviewText();
        const current = filterButtons().find(item => item.name === filter.name);
        if (!current || !filterSelected(current.element)) {
          reason = '分类选中状态已变化，停止当前标签采集';
          break;
        }
        const result=flush(sampled,state.perFilter);
        if(!result){record('已停止','用户停止或任务已暂停');return;}
        for(const position of result.observed)sampled.add(position);
        const {count,gained,total,dialog}=result;
        readable ||= result.readable;
        const scrollers=dialog?reviewScrollers(dialog):[];
        const atEnd=!scrollers.length||scrollers.every(e=>e.scrollTop+e.clientHeight>=e.scrollHeight-8);
        idle=!gained&&atEnd?idle+1:0;
        status(`商品 ${state.index+1}/${state.queue.length} / ${filter.name}：本轮 ${sampled.size} 条，累计 ${count} 条，加载 ${round+1}/${state.pages||'不限'}，空等${idle}/8`,total);
        if(state.perFilter>0&&sampled.size>=state.perFilter){reason='达到用户设置的每标签采样数量';break;}
        if(/没有更多(?:评价|了)|暂无更多|已加载全部|已显示全部|已经到底了/.test(dialog?.innerText||'')){reason='页面明确显示已到底';break;}
        if(idle>=8){reason='连续8次无新增，可能受限或加载停滞，未确认已采全';break;}
        if(!await loadMoreReviews(dialog,scrollers)){reason='没有可识别的滚动容器/下一页';break;}
      }
      record(readable?'已采样':'未读取到评价',reason);
      if (!readable && !reviewDialogs().length) {
        status('评价弹窗已关闭，采集暂停。请重新打开评价后继续。');
        return;
      }
    }
    const finished=get();finished.products[currentSku()].reviewCaptureFinishedAt=new Date().toISOString();save(finished);
    goNext();
  }
  async function startShop() {
    if(currentSku()){status('整店任务请先进入店铺的榴莲商品列表，再点击“采集本店”。当前页可用“采集当前商品”。');return;}
    if (get().running && !confirm('已有采集任务，是否停止并建立新任务？旧数据仍会保留。')) return;
    const limit = Number(document.getElementById('durian-limit').value);
    const pages = Number(document.getElementById('durian-pages').value);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 || !Number.isInteger(pages) || pages < 0 || pages > 100000) {
      alert('商品数填1～200，加载轮数填0～100000，0表示不限。'); return;
    }
    status('正在滚动店铺页面，读取商品链接……');
    for (let i=0;i<5;i++) { window.scrollBy(0,800); await delay(1000); }
    const queue = [], ids = new Set();
    const shop = document.title;
    for (const a of document.querySelectorAll('a[href]')) {
      const match = a.href.match(/^https?:\/\/item\.jd\.com\/(\d+)\.html/);
      const label = (a.title || a.textContent || a.querySelector('img')?.alt || '').trim();
      if (!match || ids.has(match[1]) || (label && !label.includes('榴莲'))) continue;
      // 页面无标题的商品链接保留，避免图片链接没有文字造成漏采。
      ids.add(match[1]); queue.push({url:'https://item.jd.com/'+match[1]+'.html', shop});
      if (queue.length >= limit) break;
    }
    if (!queue.length) { status('没有识别到榴莲商品链接，请打开本店的榴莲商品列表后重试。'); return; }
    if (!confirm(`识别到 ${queue.length} 个候选商品，将依次打开采集。店铺首页也可能包含推荐商品，请先确认当前列表属于目标店铺。是否开始？`)) return;
    const state = get();
    Object.assign(state, {running:true, queue, index:0, pages, perFilter:readSettings().perFilter,detailScrolls:readSettings().detailScrolls, token:Date.now().toString(36)});
    save(state); location.assign(queue[0].url + '#durian_run=' + state.token);
  }
  function download(name, data, type) {
    const url = URL.createObjectURL(new Blob([data], {type}));
    const a = document.createElement('a'); a.href=url; a.download=name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function reviewId(r){
    if(r.id)return r.sku+'_'+r.id;
    const fields=[r.sku,r.content,r.time,r.spec,r.score,r.referenceId,[...(r.images||[])].sort(),[...(r.videos||[])].sort()];
    let h=2166136261;
    for(const c of JSON.stringify(fields))h=Math.imul(h^c.charCodeAt(0),16777619);
    return r.sku+'_text_'+(h>>>0).toString(16);
  }
  function csvDownload(name,header,rows){
    const escape=v=>{let s=typeof v==='object'?JSON.stringify(v):String(v??'');if(/^\s*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
    download(name,'\ufeff'+[header,...rows].map(row=>row.map(escape).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  }
  function mediaManifest(){
    const state=get(),assets=[];
    const add=(sku,owner,kind,url,index,category)=>{
      url=absoluteUrl(url);if(!url)return;
      const ext=new URL(url).pathname.match(/\.(jpg|jpeg|png|webp|gif|avif|mp4|webm|m3u8)(?:$|[!/@])/i)?.[1]||(kind==='video'?'mp4':'jpg');
      assets.push({sku,owner,kind,url,categories:category||[],downloadable:/^https?:/.test(url)&&!url.includes('.m3u8'),
        filename:`${sku}_${owner.replace(/[^\w-]/g,'_')}_${kind}_${index}.${ext}`});
    };
    Object.values(state.products).forEach(p=>(p.media||[]).forEach((m,i)=>add(p.sku,'product',m.kind,m.url,i)));
    state.rows.forEach(r=>{
      (r.images||[]).forEach((url,i)=>add(r.sku,reviewId(r),'image',url,i,r.categories));
      (r.videos||[]).forEach((url,i)=>add(r.sku,reviewId(r),'video',url,i,r.categories));
      (r.append||[]).forEach((a,j)=>{
        (a.images||[]).forEach((url,i)=>add(r.sku,reviewId(r)+'_append'+j,'image',url,i,r.categories));
        (a.videos||[]).forEach((url,i)=>add(r.sku,reviewId(r)+'_append'+j,'video',url,i,r.categories));
      });
    });
    return [...new Map(assets.map(a=>[a.owner+'|'+a.kind+'|'+a.url,a])).values()];
  }
  function exportDataset(forPlatform=false){
    const {products,rows,filterRuns,downloadResults}=get();
    const dataset={schemaVersion:'2.1',exportedAt:new Date().toISOString(),filterRuns};
    if(forPlatform){
      dataset.products=Object.values(products).map(({detailHtml, ...product})=>product);
      dataset.reviews=platformReviews(rows);
      if (!dataset.reviews.length) {
        status('没有带具体标签的评价，请检查分类采集记录或导出完整数据。');
        return;
      }
      status(`平台导出 ${dataset.reviews.length} 条，跳过 ${rows.length-dataset.reviews.length} 条无具体标签评价。`);
    }else{
      Object.assign(dataset,{products:Object.values(products),reviews:rows.map(r=>({...r,exportReviewId:reviewId(r)})),
        media:mediaManifest(),downloads:downloadResults,
        limitation:'标签显示数量是平台统计值，不等于实际样本数；仅采集页面加载并成功识别的内容；未执行OCR或音视频转写'});
    }
    download(forPlatform?'榴莲_平台导入.json':'榴莲_完整数据.json',
      JSON.stringify(dataset,null,forPlatform?0:2),'application/json');
  }
  function exportRelations(){
    const {products,rows}=get();
    csvDownload('评价_标签关联.csv',['商品编号','评价ID','标签','平台标签显示数量','评价正文'],rows.flatMap(r=>
      (r.categories||[]).map(tag=>[r.sku,reviewId(r),tag,products[r.sku]?.tags?.find(t=>t.name===tag)?.count||'',r.content])));
  }
  function exportCombinedReviews(){
    csvDownload('评价标签与内容.csv',['商品编号','评价ID','评价标签','购买规格','评价内容','图片地址JSON','视频地址JSON','追评JSON'],
      get().rows.map(r=>[r.sku,reviewId(r),(r.categories||[]).join('；'),r.spec||'',r.content,r.images||[],r.videos||[],r.append||[]]));
  }
  function exportTags(){
    const {products,rows}=get(), counts=new Map();
    for(const row of rows)for(const tag of new Set(row.categories||[])){
      const key=row.sku+'|'+tag;
      counts.set(key,(counts.get(key)||0)+1);
    }
    csvDownload('平台口感标签.csv',['商品编号','标签名','平台显示数量','本地样本数量'],
      Object.values(products).flatMap(p=>(p.tags||[]).map(t=>[p.sku,t.name,t.count,counts.get(p.sku+'|'+t.name)||0])));
  }
  function exportProducts(){
    csvDownload('商品详情.csv',['商品编号','商品标题','品种','原产地','贮存条件','品牌','店铺','全部参数JSON','详情文字','媒体JSON','采集范围'],
      Object.values(get().products).map(p=>[p.sku,p.title,p.variety,p.origin,p.storage,p.brand,p.shop,p.parameters,p.detailText,p.media,p.detailScope]));
  }
  function exportCorpus(){
    const s=get();const unique=[...new Map(s.rows.map(r=>[r.sku+'|'+norm(r.content),r])).values()];
    const corpus=unique.map(r=>({reviewId:reviewId(r),sku:r.sku,categories:r.categories||[],content:r.content,append:r.append||[]}));
    download('词云语料_去重.jsonl',corpus.map(r=>JSON.stringify(r)).join('\n'),'application/x-ndjson');
  }
  async function downloadMedia(){
    if(typeof GM_download!=='function'){status('油猴未开放下载功能，请先导出媒体清单。');return;}
    const assets=mediaManifest().filter(a=>a.downloadable);
    if(!assets.length){status('未发现可直接下载的媒体地址。');return;}
    if(!confirm(`将逐个下载 ${assets.length} 个图片/视频文件。请确认浏览器下载目录，并允许油猴下载。是否继续？`))return;
    let ok=0,failed=0;
    for(const asset of assets){
      if(mediaDownloadStopped){status(`媒体下载已停止，成功${ok}，失败${failed}`);return;}
      const result=await new Promise(resolve=>{
        let settled=false;const finish=r=>{if(!settled){settled=true;clearTimeout(timer);resolve(r);}};
        const timer=setTimeout(()=>finish({status:'timeout'}),65000);
        try{GM_download({url:asset.url,name:asset.filename,saveAs:false,
          onload:()=>finish({status:'ok'}),onerror:e=>finish({status:'failed',reason:e?.error||'download error'}),ontimeout:()=>finish({status:'timeout'})});}
        catch(e){finish({status:'failed',reason:e.message});}
      });
      const s=get();s.downloadResults.push({...asset,...result,time:new Date().toISOString()});save(s);
      if(result.status==='ok')ok++;else failed++;
      status(`媒体下载 ${ok+failed}/${assets.length}，成功${ok}，失败${failed}`);await delay(500);
    }
  }
  let mediaDownloadStopped=false;
  function readSettings(){return {perFilter:Math.max(0,Math.min(100000,Number(document.getElementById('durian-quota')?.value)||0)),
    detailScrolls:Math.max(1,Math.min(100,Number(document.getElementById('durian-detail-scrolls')?.value)||30))};}
  function exportCsv() {
    const {rows,products} = get();
    if (!rows.length) { alert('还没有评价数据。'); return; }
    const count = new Map();
    rows.forEach(r => { const n=norm(r.content); if(n.length>=15) count.set(n,(count.get(n)||0)+1); });
    const hit = (s, words) => words.filter(w => String(s||'').includes(w)).join('；');
    const varieties=['金枕','猫山王','苏丹王','黑刺','青尼','干尧','托曼尼','甲仑','红虾','D24','D197','D200'];
    const origins=['泰国','马来西亚','越南','菲律宾','印度尼西亚','海南','三亚','保亭'];
    const tastes=['不甜','很甜','香甜','甜','苦','奶香','软糯','绵密','干包','水包','硬','酸','酒味','好吃','难吃'];
    const header=['店铺页面标题','商品编号','商品标题','评价ID','时间','评分','购买规格','评价原文','品种_规格','品种_评价','品种_标题参考','重量_规格','重量_评价','果肉重量证据','出肉率证据','味道关键词','味道原句','产地_规格','产地_标题参考','地域_评价提及','公开评价地区','数据来源','疑似模板风险分','筛选理由','建议排除'];
    header.push('稳定导出评价ID','所属分类和口感标签','评价图片JSON','评价视频JSON','追评JSON','详情品种','详情原产地','详情贮存条件','详情品牌','详情店铺');
    const table=rows.map(r => {
      let risk=0; const reasons=[];
      const mark=(test,score,reason)=>{if(test){risk+=score;reasons.push(reason);}};
      const empty=/此用户未填写评价内容|此用户没有填写评价|系统默认好评|默认评价/.test(r.content);
      mark(empty,80,'默认评价/无正文');
      mark(norm(r.content).length<8,15,'正文信息少');
      mark((count.get(norm(r.content))||0)>=3,45,'相同长文本至少3次');
      mark(/好评返现|五星返现|评价返现/.test(r.content),20,'提及评价激励（可能是投诉）');
      mark(/(.{3,12})\1{3,}/.test(r.content),25,'文本连续重复');
      mark(/一如既往|物美价廉|值得购买|下次还来|五星好评/.test(r.content)&&!hit(r.content,tastes)&&r.content.length>20,20,'通用模板缺少口味信息');
      const weight=s=>(String(s||'').match(/\d+(?:\.\d+)?\s*(?:[-~～至到]\s*\d+(?:\.\d+)?)?\s*(?:公斤|千克|kg|斤|克|g)/gi)||[]).join('；');
      return [r.shop,r.sku,r.title,r.id,r.time,r.score,r.spec,r.content,hit(r.spec,varieties),hit(r.content,varieties),hit(r.title,varieties),weight(r.spec),weight(r.content),
        (r.content.match(/(?:果肉|净肉|肉重)[^，。；\n]{0,12}?\d+(?:\.\d+)?\s*(?:公斤|千克|kg|斤|克|g)/gi)||[]).join('；'),
        (r.content.match(/(?:出肉率|果肉占比)[^，。；\n]{0,12}?\d+(?:\.\d+)?\s*%/g)||[]).join('；'),
        hit(r.content,tastes),r.content.split(/[。！!？?\n]/).filter(s=>hit(s,tastes)).join('；'),hit(r.spec,origins),hit(r.title,origins),hit(r.content,origins),r.region,r.source,Math.min(risk,100),reasons.join('；'),empty||(Number(r.score)>=4&&risk>=65)?'是':'否',
        reviewId(r),(r.categories||[]).join('；'),JSON.stringify(r.images||[]),JSON.stringify(r.videos||[]),JSON.stringify(r.append||[]),
        ...['variety','origin','storage','brand','shop'].map(k=>products[r.sku]?.[k]||'')];
    });
    const escape=v=>{let s=String(v??'');if(/^[\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
    download('榴莲评价_全部含筛选标记.csv','\ufeff'+[header,...table].map(r=>r.map(escape).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  }
  function stylePanel(panel) {
    const style=document.createElement('style');
    style.textContent=`
      #durian-panel {
        all:initial; position:fixed; z-index:2147483647; top:clamp(12px, 9vh, 76px); right:12px;
        width:min(396px, calc(100vw - 24px)); max-height:calc(100dvh - 24px);
        box-sizing:border-box; display:flex; flex-direction:column; overflow:hidden; isolation:isolate; color-scheme:dark;
        color:#eef4ff; background:#252b33; border:1px solid rgba(211,231,255,.22);
        border-radius:22px; box-shadow:0 24px 68px rgba(4,9,18,.34), inset 0 1px rgba(255,255,255,.1);
        font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; text-align:left;
      }
      #durian-panel *, #durian-panel *::before, #durian-panel *::after { box-sizing:border-box }
      #durian-panel [hidden] { display:none !important }
      #durian-panel :is(h2,h3,p) { margin:0; color:inherit; font:inherit }
      #durian-panel[data-collapsed] { width:min(218px, calc(100vw - 24px)); border-radius:18px }
      #durian-panel .durian-head {
        display:flex; flex:none; align-items:center; gap:10px; padding:8px 10px 8px 13px;
        cursor:grab; touch-action:none; user-select:none;
      }
      #durian-panel[data-dragging] .durian-head { cursor:grabbing }
      #durian-panel .durian-mark {
        width:30px; height:30px; display:grid; place-items:center; flex:none; border-radius:9px;
        background:linear-gradient(150deg,#b9f4ec,#70b8d1); color:#112936;
        box-shadow:inset 0 1px rgba(255,255,255,.55), 0 4px 14px rgba(112,213,218,.18);
      }
      #durian-panel .durian-mark::after {
        content:""; width:17px; height:13px; border:1.5px solid currentColor; border-radius:4px;
        background:linear-gradient(currentColor,currentColor) 4px 4px / 7px 1.5px no-repeat,
                   linear-gradient(currentColor,currentColor) 4px 7px / 5px 1.5px no-repeat;
      }
      #durian-panel h2 { min-width:0; overflow:hidden; text-overflow:ellipsis; font-size:16px; font-weight:650; white-space:nowrap }
      #durian-panel h3 { font-size:13px; font-weight:650 }
      #durian-panel .durian-body { display:flex; flex-direction:column; min-height:0 }
      #durian-panel .durian-controls { min-height:0; overflow:auto; padding:0 14px 14px; scrollbar-width:thin }
      #durian-panel .durian-controls > section { margin:0 0 9px }
      #durian-panel .durian-tabs {
        position:relative; display:grid; flex:none; grid-template-columns:repeat(3,1fr); gap:3px; padding:4px;
        border:1px solid rgba(210,230,255,.13); border-radius:999px; background:#1b212a;
        margin:0 14px 12px;
      }
      #durian-panel .durian-pill {
        position:absolute; left:0; top:4px; bottom:4px; z-index:0; border-radius:999px; pointer-events:none;
        background:linear-gradient(155deg,rgba(237,250,255,.23),rgba(133,207,218,.095));
        backdrop-filter:blur(11px) saturate(160%);
        box-shadow:inset 0 0 0 1px rgba(235,250,255,.34), inset 0 1px rgba(255,255,255,.27),
                   0 3px 12px rgba(5,15,27,.25);
      }
      #durian-panel button {
        appearance:none; border:1px solid rgba(210,230,255,.16); border-radius:10px; margin:0;
        min-height:38px; padding:7px 9px; cursor:pointer; color:#edf5ff; font:inherit; line-height:1.35;
        background:rgba(225,240,255,.07); transition:background .18s,border-color .18s,color .18s;
      }
      #durian-panel button:hover { background:rgba(225,240,255,.15); border-color:rgba(208,239,255,.32) }
      #durian-panel :is(button,input,.durian-head):focus-visible { outline:2px solid #a1e7ea; outline-offset:-2px }
      #durian-panel #durian-window-toggle {
        margin-left:auto; width:38px; min-height:38px; flex:none; padding:0;
        display:grid; place-items:center; border-radius:50%; color:#d4e2ef; touch-action:manipulation;
      }
      #durian-panel #durian-window-toggle::before { content:""; width:13px; height:2px; border-radius:2px; background:currentColor }
      #durian-panel[data-collapsed] #durian-window-toggle::before { height:10px; border:1.5px solid currentColor; background:none; border-radius:3px }
      #durian-panel [role="tab"] { position:relative; z-index:1; border:0; border-radius:999px; background:transparent; color:#b8c6d8 }
      #durian-panel [role="tab"]:hover { background:transparent; color:#fff }
      #durian-panel [role="tab"][aria-selected="true"] { color:#f7ffff; font-weight:650 }
      #durian-panel .durian-card-shell { perspective:800px; margin-bottom:9px }
      #durian-panel .durian-card-shell:last-child { margin-bottom:0 }
      #durian-panel .durian-card {
        --light-x:50%; --light-y:50%; --tilt-x:0deg; --tilt-y:0deg; --glow:0;
        position:relative; isolation:isolate; padding:12px; display:grid; gap:9px;
        border:1px solid rgba(222,236,255,.14); border-radius:15px;
        background:linear-gradient(145deg,#222a39,#151d2d);
        backdrop-filter:blur(14px) saturate(125%); box-shadow:inset 0 1px rgba(255,255,255,.045);
        transform:rotateX(var(--tilt-x)) rotateY(var(--tilt-y)); transition:transform .29s cubic-bezier(.2,.7,.25,1);
      }
      #durian-panel .durian-card[data-tracking] { transition-duration:.1s }
      #durian-panel .durian-card::before, #durian-panel .durian-card::after {
        content:""; pointer-events:none; position:absolute; inset:0; border-radius:inherit;
        opacity:var(--glow); transition:opacity .25s;
      }
      #durian-panel .durian-card::before {
        z-index:-1; background:radial-gradient(135px circle at var(--light-x) var(--light-y),rgba(170,225,250,.21),transparent 76%);
      }
      #durian-panel .durian-card::after {
        padding:1px; background:radial-gradient(105px circle at var(--light-x) var(--light-y),rgba(216,250,255,.86),transparent);
        mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0); mask-composite:exclude;
      }
      #durian-panel .durian-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px }
      #durian-panel .durian-wide { grid-column:1/-1 }
      #durian-panel .durian-primary { color:#10242b; background:#a7e5e4; border-color:#beefec; font-weight:650 }
      #durian-panel .durian-primary:hover { color:#0d242b; background:#c3f3ef; border-color:#d5fff9 }
      #durian-panel .durian-danger { color:#ffced5 }
      #durian-panel .durian-muted { color:#aebed2; font-size:12px }
      #durian-panel .durian-field { display:grid; gap:4px; color:#dce8f7 }
      #durian-panel input {
        appearance:auto; box-sizing:border-box; width:100%; min-width:0; height:34px; margin:0; padding:4px 8px;
        border:1px solid rgba(210,230,255,.18); border-radius:8px;
        background:rgba(5,12,26,.5); color:#f0f7ff; font:inherit;
      }
      #durian-panel .durian-status-head { display:flex; justify-content:space-between; align-items:center; gap:8px }
      #durian-panel .durian-status-head button { min-height:32px; padding:4px 10px }
      #durian-panel #durian-status { white-space:pre-wrap; overflow-wrap:anywhere; max-height:6em; overflow:auto }
      @media(prefers-reduced-motion:reduce) {
        #durian-panel *, #durian-panel *::before, #durian-panel *::after { transition:none }
      }
      @media(pointer:coarse) {
        #durian-panel button, #durian-panel .durian-status-head button, #durian-panel #durian-window-toggle { min-height:44px }
        #durian-panel #durian-window-toggle { width:44px }
      }
    `;
    panel.append(style);
  }

  function wirePanelWindow(panel) {
    const head=panel.querySelector('.durian-head');
    const toggle=panel.querySelector('#durian-window-toggle');
    const body=panel.querySelector('#durian-window-body');
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const key='jd_durian_panel_position';
    const saved=GM_getValue(key,{})||{};
    const margin=12;
    let collapsed=saved.collapsed===true, transition, fade, drag;

    function position(x,y,width,height) {
      const maxX=Math.max(margin,document.documentElement.clientWidth-width-margin);
      const maxY=Math.max(margin,window.innerHeight-height-margin);
      panel.style.left=Math.min(maxX,Math.max(margin,x))+'px';
      panel.style.top=Math.min(maxY,Math.max(margin,y))+'px';
      panel.style.right='auto';
    }
    function remember() {
      const {left,top}=panel.style;
      GM_setValue(key,{x:parseFloat(left),y:parseFloat(top),collapsed});
    }
    function layout() {
      panel.toggleAttribute('data-collapsed',collapsed);
      body.hidden=body.inert=collapsed;
      const label=collapsed?'恢复采集面板':'缩小采集面板';
      toggle.setAttribute('aria-expanded',String(!collapsed));
      toggle.setAttribute('aria-label',label);
      toggle.title=label;
    }
    function fit() {
      transition?.cancel();fade?.cancel();
      transition=fade=null;
      layout();
      const {left,top,width,height}=panel.getBoundingClientRect();
      if(drag)Object.assign(drag,{width,height});
      position(left,top,width,height);
    }

    layout();
    const initial=panel.getBoundingClientRect();
    position(Number.isFinite(saved.x)?saved.x:initial.left,Number.isFinite(saved.y)?saved.y:initial.top,
      initial.width,initial.height);
    toggle.onclick=()=>{
      if(drag)return;
      const from=panel.getBoundingClientRect(), opacity=getComputedStyle(body).opacity;
      transition?.cancel();fade?.cancel();
      transition=fade=null;
      collapsed=!collapsed;
      layout();
      const {width,height}=panel.getBoundingClientRect();
      position(from.left,from.top,width,height);
      remember();
      if(reduced.matches||!panel.animate)return;
      const to=panel.getBoundingClientRect();
      if(collapsed)body.hidden=false;
      const frame=rect=>Object.fromEntries(['left','top','width','height'].map(prop=>[prop,rect[prop]+'px']));
      const timing={duration:260,easing:'cubic-bezier(.22,.7,.24,1)'};
      fade=body.animate({opacity:collapsed?[opacity,0]:[0,1]},timing);
      transition=panel.animate([frame(from),frame(to)],timing);
      transition.onfinish=()=>{body.hidden=collapsed;transition=fade=null;};
    };

    head.addEventListener('pointerdown',event=>{
      if(drag||transition||event.button!==0||event.target.closest('button'))return;
      const {left,top,width,height}=panel.getBoundingClientRect();
      drag={id:event.pointerId,width,height,dx:event.clientX-left,dy:event.clientY-top};
      head.setPointerCapture(event.pointerId);
      panel.setAttribute('data-dragging','');
    });
    head.addEventListener('pointermove',event=>{
      if(drag?.id===event.pointerId)position(event.clientX-drag.dx,event.clientY-drag.dy,drag.width,drag.height);
    });
    for(const name of ['pointerup','pointercancel','lostpointercapture'])head.addEventListener(name,event=>{
      if(drag?.id!==event.pointerId)return;
      drag=null;panel.removeAttribute('data-dragging');remember();
    });
    head.addEventListener('keydown',event=>{
      const directions={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
      if(event.target!==head||!Object.hasOwn(directions,event.key)||transition)return;
      event.preventDefault();
      const [x,y]=directions[event.key], step=event.shiftKey?48:12;
      const {left,top,width,height}=panel.getBoundingClientRect();
      position(left+x*step,top+y*step,width,height);remember();
    });
    window.addEventListener('resize',fit);
    reduced.addEventListener('change',fit);
  }

  function wirePanelMotion(panel) {
    const tabs=[...panel.querySelectorAll('[role="tab"]')], pill=panel.querySelector('.durian-pill');
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let active=tabs[0], animation;
    function move(tab, animate) {
      const current=pill.getBoundingClientRect(), track=tab.parentElement.getBoundingClientRect();
      const from=current.left-track.left-tab.parentElement.clientLeft, x=tab.offsetLeft, width=tab.offsetWidth;
      animation?.cancel();
      pill.style.width=width+'px';
      pill.style.transform=`translateX(${x}px)`;
      if(!animate||reduced.matches||!pill.animate||!current.width||Math.abs(x-from)<1)return;
      const delta=x-from, overshoot=Math.sign(delta)*Math.min(6,Math.abs(delta)*.055);
      const frame=(left,scale=1,height=1)=>`translateX(${left}px) scale(${scale},${height})`;
      animation=pill.animate([
        {offset:0,width:current.width+'px',transform:frame(from),easing:'cubic-bezier(.24,.72,.22,1)'},
        {offset:.34,width:width+'px',transform:frame(from+delta*.69,1.2,.94),easing:'ease-out'},
        {offset:.67,transform:frame(x+overshoot,1.035,.985),easing:'ease-in-out'},
        {offset:.85,transform:frame(x-overshoot*.28,.99,1.008),easing:'ease-out'},
        {offset:1,transform:frame(x)},
      ],{duration:240});
    }
    function select(tab) {
      if(tab===active)return;
      active=tab;
      for(const button of tabs) {
        const selected=button===tab;
        button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;
        panel.querySelector('#'+button.getAttribute('aria-controls')).hidden=!selected;
      }
      move(tab,true);
    }
    for(const tab of tabs) {
      tab.addEventListener('pointerdown',event=>{
        if(event.pointerType==='mouse'&&event.button===0)select(tab);
      });
      tab.onclick=()=>select(tab);
      tab.onkeydown=event=>{
        const index=tabs.indexOf(tab);
        const keys={ArrowLeft:(index+tabs.length-1)%tabs.length,ArrowRight:(index+1)%tabs.length,Home:0,End:tabs.length-1};
        if(!Object.hasOwn(keys,event.key))return;
        event.preventDefault();const next=tabs[keys[event.key]];select(next);next.focus();
      };
    }
    move(active,false);
    new ResizeObserver(()=>move(active,false)).observe(tabs[0].parentElement);
    for(const shell of panel.querySelectorAll('.durian-card-shell')) {
      const card=shell.firstElementChild;
      function reset() {
        card.removeAttribute('data-tracking');
        for(const prop of ['--tilt-x','--tilt-y','--glow'])card.style.removeProperty(prop);
      }
      shell.addEventListener('pointermove',event=>{
        if(event.pointerType==='touch'||reduced.matches)return;
        const bounds=shell.getBoundingClientRect();
        const unit=(value,start,length)=>Math.max(0,Math.min(1,(value-start)/length));
        const x=unit(event.clientX,bounds.left,bounds.width), y=unit(event.clientY,bounds.top,bounds.height);
        // Cap the combined diagonal tilt, keeping each corner within four degrees.
        const dx=(2*x-1), dy=(1-2*y), limit=3.8/Math.max(1,Math.hypot(dx,dy));
        card.setAttribute('data-tracking','');
        card.style.setProperty('--light-x',(x*100)+'%');
        card.style.setProperty('--light-y',(y*100)+'%');
        card.style.setProperty('--tilt-x',(dy*limit)+'deg');
        card.style.setProperty('--tilt-y',(dx*limit)+'deg');
        card.style.setProperty('--glow','1');
      });
      shell.addEventListener('pointerleave',reset);
      shell.addEventListener('pointercancel',reset);
      reduced.addEventListener('change',reset);
    }
    reduced.addEventListener('change',()=>move(active,false));
  }

  async function mount() {
    if (!document.body) { setTimeout(mount,200); return; }
    if (/passport|safe/.test(location.hostname)) return;
    const panel=document.createElement('div');panel.id='durian-panel';
    panel.setAttribute('role','region');
    panel.setAttribute('aria-labelledby','durian-title');
    const sections=[['capture','采集'],['export','导出'],['settings','设置']];
    const card=body=>`<div class="durian-card-shell"><div class="durian-card">${body}</div></div>`;
    const field=(id,label,value,min,max)=>`<label class="durian-field">${label}
      <input id="durian-${id}" type="number" value="${value}" min="${min}" max="${max}"></label>`;
    panel.innerHTML=`
      <header class="durian-head" tabindex="0" title="拖动标题栏移动面板，也可用方向键">
        <span class="durian-mark" aria-hidden="true"></span><h2 id="durian-title">榴莲评价采集</h2>
        <button type="button" id="durian-window-toggle" aria-controls="durian-window-body"></button>
      </header>
      <div id="durian-window-body" class="durian-body">
      <div class="durian-tabs" role="tablist" aria-label="采集工具">
        <span class="durian-pill" aria-hidden="true"></span>
        ${sections.map(([id,label],i)=>`<button type="button" role="tab" id="durian-tab-${id}"
          aria-controls="durian-section-${id}" aria-selected="${i===0}" tabindex="${i===0?0:-1}">${label}</button>`).join('')}
      </div>
      <div class="durian-controls">
        <section role="tabpanel" id="durian-section-capture" aria-labelledby="durian-tab-capture">
          ${card(`<h3>采集任务</h3><div class="durian-grid">
            <button type="button" id="durian-single" class="durian-primary durian-wide">采集当前商品</button>
            <button type="button" id="durian-start">采集本店</button>
            <button type="button" id="durian-resume">继续当前商品</button>
          </div>`)}
        </section>
        <section role="tabpanel" id="durian-section-export" aria-labelledby="durian-tab-export" hidden>
          ${card(`<h3>评价与商品</h3><div id="durian-data-actions" class="durian-grid">
            <button type="button" class="durian-primary durian-wide" id="durian-platform">导出供平台导入（仅含有标签的评价）</button>
            <button type="button" id="durian-csv">导出 CSV</button>
            <button type="button" id="durian-json">导出完整 JSON</button>
          </div><p class="durian-muted">评价 CSV 中的疑似刷评仅作标记。</p>`)}
          ${card(`<h3>媒体</h3><div id="durian-media-actions" class="durian-grid"></div>
            <p class="durian-muted">文件保存到浏览器设置的下载目录。</p>`)}
        </section>
        <section role="tabpanel" id="durian-section-settings" aria-labelledby="durian-tab-settings" hidden>
          ${card(`<h3>采集范围</h3><div class="durian-grid">
            ${field('limit','最多商品',20,1,200)}${field('pages','评价加载轮数',0,0,100000)}
            ${field('quota','每标签条数',0,0,100000)}${field('detail-scrolls','详情滚动轮数',30,1,100)}
          </div><p class="durian-muted">评价加载轮数和每标签条数填 0 表示不限。未确认到底时会记录停止原因。</p>`)}
          ${card(`<h3>本地维护</h3><div class="durian-grid">
            <button type="button" id="durian-diagnostic">导出诊断</button>
            <button type="button" class="durian-danger" id="durian-clear">清空本地数据</button>
          </div>`)}
        </section>
        ${card(`<div class="durian-status-head"><h3>采集状态</h3>
          <button type="button" class="durian-danger" id="durian-stop">停止</button></div>
          <div id="durian-status" class="durian-muted" role="status"></div>`)}
      </div>
      </div>`;
    stylePanel(panel);
    document.body.appendChild(panel);
    wirePanelWindow(panel);
    wirePanelMotion(panel);
    const stored=get();
    if(stored.queue[stored.index]){
      for(const [id,key] of [['pages','pages'],['quota','perFilter'],['detail-scrolls','detailScrolls']]){
        if(stored[key]!=null)panel.querySelector('#durian-'+id).value=stored[key];
      }
    }
    let busy=false;
    const run=async()=>{if(busy)return;busy=true;try{await collectProduct();}catch(e){status('已暂停：'+e.message);}finally{busy=false;}};
    panel.querySelector('#durian-start').onclick=()=>startShop().catch(e=>status(e.message));
    panel.querySelector('#durian-single').onclick=()=>{
      if(busy){status('正在采集，请等待或先停止当前任务。');return;}
      if(!currentSku()){status('请在京东商品详情页点击此按钮。');return;}
      const state=get();
      Object.assign(state,{running:true,index:0,pages:Math.max(0,Math.min(100000,Number(panel.querySelector('#durian-pages').value)||0)),
        ...readSettings(),queue:[{url:location.origin+location.pathname,shop:''}],token:Date.now().toString(36)});
      save(state);history.replaceState(null,'','#durian_run='+state.token);
      status('正在采集商品详情，随后会提示你打开「全部评价」。');run();
    };
    panel.querySelector('#durian-diagnostic').onclick=()=>{
      const roots=modernReviewRoots();
      const nodes=[...document.querySelectorAll('span,div,a,p')].filter(e=>
        e.children.length<2&&/^[^\s]{0,15}[*＊]{2,}[^\s]{0,15}$/.test(e.textContent.trim())).slice(0,20);
      const paths=nodes.map(e=>{const path=[];for(let n=e,i=0;n&&i<6;n=n.parentElement,i++)path.push({tag:n.tagName,class:n.className,textLength:n.textContent.length});return path;});
      download('榴莲评价_页面诊断.json',JSON.stringify({version:'2.0.0',url:location.origin+location.pathname,
        classicCount:document.querySelectorAll('#comment .comment-item, .comment-list .comment-item').length,
        modernRootCount:roots.length,networkCount:captured.length,visibleReviews:domReviews(),elementPaths:paths,
        filters:filterButtons().map(({element,...f})=>({...f,selected:filterSelected(element)})),scrollContainers:reviewScrollers().map(e=>({tag:e.tagName,class:e.className,clientHeight:e.clientHeight,scrollHeight:e.scrollHeight,scrollTop:e.scrollTop})),
        product:get().products[currentSku()]||null,filterRuns:get().filterRuns.filter(r=>r.sku===currentSku())},null,2),'application/json');
    };
    panel.querySelector('#durian-resume').onclick=()=>{
      if(busy){status('上一轮尚未退出，请稍后再继续。');return;}
      const s=get();
      if(!currentSku() || !s.queue[s.index]) {
        status('请先返回当前队列中的商品页面；也可在店铺页重新点击采集本店。'); return;
      }
      if(!s.queue[s.index].url.includes('/'+currentSku()+'.html')){
        status('当前页面与待采商品不一致，请回到队列指定的商品页。');return;
      }
      Object.assign(s,readSettings(),{pages:Math.max(0,Math.min(100000,Number(panel.querySelector('#durian-pages').value)||0))});
      s.running=true;save(s);location.hash='durian_run='+s.token;run();
    };
    panel.querySelector('#durian-stop').onclick=()=>{const s=get();s.running=false;mediaDownloadStopped=true;save(s);status('已停止，数据保留，可导出。');};
    panel.querySelector('#durian-csv').onclick=exportCsv;
    panel.querySelector('#durian-json').onclick=()=>exportDataset();
    panel.querySelector('#durian-platform').onclick=()=>exportDataset(true);
    const exports={
      data:[['导出标签+评价合表',exportCombinedReviews],['导出商品详情',exportProducts],['导出口感标签',exportTags],
        ['导出评价-标签表',exportRelations],['导出词云语料',exportCorpus]],
      media:[['导出媒体清单',()=>download('媒体清单.json',JSON.stringify(mediaManifest(),null,2),'application/json')],
        ['下载图片/视频',()=>{mediaDownloadStopped=false;downloadMedia().catch(e=>status(e.message));}]]
    };
    for(const [group,actions] of Object.entries(exports))for(const [label,handler] of actions) {
      const button=document.createElement('button');
      button.type='button';button.textContent=label;button.onclick=handler;
      panel.querySelector('#durian-'+group+'-actions').append(button);
    }
    panel.querySelector('#durian-clear').onclick=()=>{if(confirm('清空本脚本已保存的全部评价和队列？')){save({running:false,rows:[],queue:[],index:0});status('已清空。');}};
    status(message); await run();
  }
  mount();
})();
