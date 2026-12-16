// 在内存沙箱中验证油猴合并与异步行为，无需访问京东。
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
let release;
const unsafeWindow = {
  fetch: () => new Promise(resolve => { release = resolve; }),
  XMLHttpRequest: class {}
};
const scope = {
  console, unsafeWindow, URL, URLSearchParams,
  location: new URL('https://item.jd.com/10001.html#durian_run=x')
};
const source = fs.readFileSync(path.resolve(__dirname, '../scripts/京东榴莲评价.user.js'), 'utf8');
const script = source.replace(/\n\s*mount\(\);\s*\}\)\(\);\s*$/, `
  globalThis.testApi = {
    mergeReviewRows,reviewId,
    pending:()=>captured,
    switchFilter:()=>{generation++;captured=[];}
  };
})();`);
vm.runInNewContext(script, scope);
const {mergeReviewRows, reviewId, pending, switchFilter} = scope.testApi;
const sku = '10001';
function row(id, time='2026-12-01 10:00:00') {
  return {sku, content:'金枕榴莲真的特别香甜',time,spec:'3斤',images:[],id};
}
const saved = [];
mergeReviewRows(saved,[
  {...row(''),score:5,images:['https://example.invalid/one.jpg']},
  {...row('','2026-12-01 11:00:00'),score:1,images:['https://example.invalid/two.jpg']}
],sku,'全部');
assert.equal(saved.length,2);
assert.notEqual(reviewId(row('')),reviewId({...row(''),spec:'4斤'}));
const sample = new Set();
mergeReviewRows(saved, [row('1'),row('2'),row('3')],sku,'好评', sample, 1);
mergeReviewRows(saved, [row('4')],sku,'好评', sample, 1);
assert.equal(sample.size,1);
assert.equal(saved.length,3);
(async()=>{
  const old = unsafeWindow.fetch('simulated');
  switchFilter();
  release({url:'https://example.jd.com/mock',clone:()=>({
    text:async()=>JSON.stringify({comments:[{commentId:'1',commentData:'上一分类的好评',score:5}]})
  })});
  await old;
  await new Promise(r=>setImmediate(r));
  assert.equal(pending().length,0);
  console.log('User script merge, quota and late response checks passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
