// index.html 的三塊 inline script 各自編譯得過嗎。用法：node check.js
var fs = require('fs'), vm = require('vm');
var html = fs.readFileSync('C:/Users/USER/Desktop/落雨梨花/index.html', 'utf8');
var re = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;
var blocks = [], m;
while ((m = re.exec(html))) blocks.push({ code: m[1], at: m.index });
if (blocks.length !== 3) {
  console.log('FAIL inline script 應該是 3 塊，現在是 ' + blocks.length + ' 塊');
  process.exit(1);
}
var bad = 0;
blocks.forEach(function (b, i) {
  var line = html.slice(0, b.at).split('\n').length;
  try {
    new vm.Script(b.code, { filename: 'block' + (i + 1) });
    console.log('OK   第 ' + (i + 1) + ' 塊（第 ' + line + ' 行起，' + b.code.split('\n').length + ' 行）編譯得過');
  } catch (e) {
    bad++;
    console.log('FAIL 第 ' + (i + 1) + ' 塊（第 ' + line + ' 行起）：' + e.message);
  }
});
console.log('');
console.log(bad === 0 ? '每一塊都編譯得過' : bad + ' 塊編譯不過');
process.exit(bad === 0 ? 0 : 1);
