// 前端的 FNS 清單 vs 後端 handlers 的鍵，一一對得上嗎。用法：node crosscheck.js
var fs = require('fs');
var html = fs.readFileSync('C:/Users/USER/Desktop/落雨梨花/index.html', 'utf8');
var api = fs.readFileSync('C:/Users/USER/Desktop/落雨梨花/supabase/functions/lylhapi/index.ts', 'utf8');
var m = html.match(/var FNS = \[([\s\S]*?)\];/);
if (!m) { console.log('FAIL 找不到 FNS 清單'); process.exit(1); }
var fns = m[1].split(',').map(function (x) { return x.trim().replace(/^'|'$/g, ''); }).filter(Boolean);
var i = api.indexOf('const handlers: Record<');
if (i < 0) { console.log('FAIL 找不到 handlers 物件'); process.exit(1); }
var j = api.indexOf('{', i), d = 0, k = j;
for (; k < api.length; k++) {
  if (api[k] === '{') d++;
  else if (api[k] === '}') { d--; if (d === 0) break; }
}
var handlers = [];
api.slice(j + 1, k).split('\n').forEach(function (line) {
  var mm = line.match(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\s*:/);
  if (mm) handlers.push(mm[1]);
});
var hset = {}; handlers.forEach(function (h) { hset[h] = true; });
var fset = {}; fns.forEach(function (f) { fset[f] = true; });
console.log('前端 FNS ' + fns.length + ' 支，後端 handlers ' + handlers.length + ' 支');
var fail = 0;
function bad(list, what) { if (list.length) { fail++; console.log('FAIL ' + what + '：' + list.join('、')); } }
bad(fns.filter(function (f) { return !hset[f]; }), '前端有、後端沒有');
bad(handlers.filter(function (h) { return !fset[h]; }), '後端有、前端沒有');
bad(fns.filter(function (f, n) { return fns.indexOf(f) !== n; }), '前端重複');
bad(handlers.filter(function (h, n) { return handlers.indexOf(h) !== n; }), '後端重複');
console.log('');
console.log(fail === 0 ? '一一對得上' : fail + ' 項對不上');
process.exit(fail === 0 ? 0 : 1);
