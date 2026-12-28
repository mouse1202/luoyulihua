/* 白牌（第七種出勤狀態）。用法：node tools/whitecheck.js
 *
 * 白牌跟前面六種都不一樣的兩點，整個設計就是繞著這兩點轉的：
 *   1. 出勤率完全不算 —— 分子分母都不進，跟 X 同一邊
 *      （黃牌、藍牌是「算應出席、不算出勤」，那是扣分，白牌不是處分）
 *   2. 排表照樣收他 —— 白牌是「這一場不計分」，不是「不能打」
 *
 * 加一種狀態要同時動十幾個地方（migration 0042 的註解有完整清單），
 * 漏掉其中一個多半是安靜地壞：欄位錯位、名字在下拉出現兩次、
 * 或是出勤率默默算錯。所以一條一條釘住。
 */
var fs = require('fs');
var vm = require('vm');

var UI = 'C:/Users/USER/Desktop/落雨梨花/index.html';
var API = 'C:/Users/USER/Desktop/落雨梨花/supabase/functions/lylhapi/index.ts';
var MIG = 'C:/Users/USER/Desktop/落雨梨花/supabase/migrations/0042_attendance_status_add_white_card.sql';
var STUB = 'C:/Users/USER/Desktop/落雨梨花/tools/stub.js';
var html = fs.readFileSync(UI, 'utf8');
var api = fs.readFileSync(API, 'utf8');
var mig = fs.readFileSync(MIG, 'utf8');
var stub = fs.readFileSync(STUB, 'utf8');

var fail = 0;
function head(t) { console.log('\n── ' + t + ' ──'); }
function ok(cond, what) {
  console.log((cond ? 'OK   ' : 'FAIL ') + what);
  if (!cond) fail++;
}
function ui(t, what) { ok(html.indexOf(t) >= 0, what); }
function be(t, what) { ok(api.indexOf(t) >= 0, what); }
function eq(a, b, what) {
  var same = JSON.stringify(a) === JSON.stringify(b);
  ok(same, what + (same ? '' : '\n       得到 ' + JSON.stringify(a) + '\n       要   ' + JSON.stringify(b)));
}
function grab(name, ctx) {
  var at = html.indexOf('function ' + name + '(');
  if (at < 0) { ok(false, '找不到 ' + name); return null; }
  var open = html.indexOf('{', at), d = 0, i = open;
  for (; i < html.length; i++) {
    if (html[i] === '{') d++;
    else if (html[i] === '}') { d--; if (d === 0) break; }
  }
  var sandbox = Object.assign({}, ctx || {});
  vm.createContext(sandbox);
  new vm.Script(html.slice(at, i + 1) + '\nthis.__f = ' + name + ';').runInContext(sandbox);
  return sandbox.__f;
}

/* ══════════ 一、出勤率：完全不算 ══════════ */
head('一、出勤率完全不算');

var statsCount_ = grab('statsCount_');
if (statsCount_) {
  var idx9 = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  var idx6 = [0, 1, 2, 3, 4, 5];
  var z9 = '0'.repeat(9), z6 = '0'.repeat(6);
  // 出勤2 請假1 黃牌1 藍牌1 X1，後面再掛三場白牌
  var 有白牌 = statsCount_({ marks: 'OOLYBXWWW', vids: z9, cmds: z9 }, idx9, idx9);
  var 沒白牌 = statsCount_({ marks: 'OOLYBX', vids: z6, cmds: z6 }, idx6, idx6);

  eq(有白牌.white, 3, '白牌有被數到');
  eq(有白牌.other, 0, "'W' 是認得的代號，不會掉進 other");
  eq(有白牌.due, 沒白牌.due, '多三場白牌，應出席不變（分母不進）');
  eq(有白牌.rate, 沒白牌.rate, '多三場白牌，出勤率不變');
  eq(有白牌.score, 沒白牌.score, '多三場白牌，出勤分不變');
  eq(有白牌.due, 5, '應出席 = 出勤2＋請假1＋臨時0＋黃1＋藍1');
  eq(有白牌.present, 2, '白牌不會被誤算成出勤');

  // 全白牌的人：一場都沒得算，出勤率要是 null 而不是 0%
  var 全白 = statsCount_({ marks: 'WWWW', vids: '0000', cmds: '0000' }, [0, 1, 2, 3], [0, 1, 2, 3]);
  eq(全白.due, 0, '整段都是白牌 → 應出席 0');
  eq(全白.rate, null, '整段都是白牌 → 出勤率是 null（不是 0%）');
}

ui("        else if (ch === 'W') c.white++;", "'W' 進 c.white");
ok(html.indexOf('c.due = c.present + c.leave + c.temp + c.yellow + c.blue;') >= 0 &&
   html.indexOf('c.due = c.present + c.leave + c.temp + c.yellow + c.blue + c.white') < 0,
   '白牌沒有被加進分母');
ok(/c\.score = c\.present - c\.yellow;/.test(html), '出勤分公式沒被動到');
ui("'white', 'other', 'due',", 'statsAddCounts_ 會累加 white');
be('"白牌": "W",', '後端代號是 W');
ok(!/"(出勤|請假|臨時請假|黃牌|藍牌|X)": "W"/.test(api), 'W 沒有跟別的狀態撞號');

/* ══════════ 二、排表照樣收他 ══════════ */
head('二、排表照樣收他');

ui("var ROSTER_POOL_STATUSES = ['出勤', '白牌'];", '前端：排得進格子的是出勤和白牌');
be('const PLACEABLE = ["出勤", "白牌"];', '後端：同一份');
be('return cands.filter((c) => PLACEABLE.indexOf(statusByName[c.name] || "出勤") >= 0)',
  '後端候選名單用 PLACEABLE 篩，不再只收「出勤」');
ui("          return st && ROSTER_POOL_STATUSES.indexOf(st) < 0;",
  '「排不上的人」用同一份算 —— 不然白牌會在下拉出現兩次');
ok(html.indexOf("          return st && st !== '出勤';") < 0,
  '舊的「不是出勤就是排不上」已經拿掉');

// 可排人數那一行不該扣白牌（白牌排得進去）
ok(/var counts = \{ '請假': 0, '臨時請假': 0, 'X': 0, '黃牌': 0, '藍牌': 0 \};/.test(html),
  '可排人數只扣那五種，沒有扣白牌');

/* ══════════ 三、白牌窗格 ══════════ */
head('三、白牌窗格');

ui('id="roster-white-list"', '左欄有白牌名單');
ui('id="roster-white-count"', '白牌人數');
ui('<div class="roster-substitutes-group">白牌</div>', '窗格標題是白牌');
ui('這一場不計分<span id="roster-white-count">', '副標講清楚白牌是什麼');
ui("        var pickAll = function (statusOk) {", '白牌不分身分組，用另一支收集');
ui("          pickAll(function (st) { return st === '白牌'; }), '這一場沒有人掛白牌');",
  '白牌那一格有在畫');
// 不該被拆成三個身分組 —— 那是請假那三格的作法
ok(html.indexOf('roster-club-white-list') < 0 && html.indexOf('roster-both-white-list') < 0,
  '白牌只有一格，沒有照身分組拆成三格');

/* ══════════ 四、出勤那一頁 ══════════ */
head('四、出勤那一頁');

ui("var ATTENDANCE_STATUS_OPTIONS = ['出勤', '請假', '臨時請假', 'X', '黃牌', '藍牌', '白牌'];",
  '下拉有七種了');
ui("      '白牌': 'att_st_white'", '白牌對到 att_st_white');
be('"白牌": "att_st_white",', '後端同一份');
ui("var BULK_KEEP_STATUSES = ['請假', '臨時請假', '黃牌', '藍牌', '白牌'];",
  '整批調整不會洗掉已經掛的白牌');
ui('id="stat-white"', '多一個白牌數的框');
ui("      document.getElementById('stat-white').textContent = counts['白牌'];", '白牌數有在更新');
ui("        row.classList.toggle('attendance-row-white', status === '白牌');", '白牌那一列會標出來');
ui('#attendance-view .attendance-row-white .attendance-status {', '白牌有自己的底色');
// 白牌是事前就知道的事，不像藍牌是比賽當下才發生 → 不進 CLERK_LOCKED_ALLOWED
ok(html.indexOf("var CLERK_LOCKED_ALLOWED = ['出勤', 'X', '黃牌', '藍牌'];") >= 0,
  '鎖表後文書不能補白牌（刻意的，白牌事前就知道）');
// 黃牌藍牌才是「全員調整」不給選的，白牌可以
ok(html.indexOf("var BULK_EXCLUDE_STATUSES = ['黃牌', '藍牌'];") >= 0,
  '白牌留在「全員調整」的下拉裡');

/* ══════════ 五、權限：幫眾也能選 ══════════ */
head('五、權限');

ok(/\('att_st_white', '出勤類別', '設「白牌」', true, true, true, false, true, 7\)/.test(mig),
  '管理／文書／指揮／幫眾可以，俱樂部不行');
be('if (!r) return (status === "出勤" || status === "請假" || status === "白牌")',
  '權限表讀不到時，白牌跟出勤、請假一樣不用通行證');

/* ══════════ 六、欄位對齊 ══════════ */
head('六、欄位對齊');

var grid = html.match(/grid-template-columns: 1\.35fr[^;]*/);
var gridN = grid ? grid[0].trim().split(/\s+/).length - 1 : 0;
var cols = html.match(/var cols = \[([\s\S]*?)\];/);
var colsN = cols ? (cols[1].match(/\[/g) || []).length : 0;
var xhead = html.match(/var head = \['姓名', '職業', '身分',[\s\S]*?\];/);
var xheadN = xhead ? xhead[0].split(',').length : 0;
eq(gridN, 17, '出勤率表格的 CSS 欄數');
eq(colsN, 17, '出勤率表格的欄位定義');
eq(xheadN, 17, '匯出第一張表的表頭');
ui('statsNum_(c.blue) + statsNum_(c.x) + statsNum_(c.white) +',
  '表格列真的有畫白牌那一格（標題有、格子沒有的話整列會錯位）');
ui("                    c.present, c.unreg, c.leave, c.temp, c.yellow, c.blue, c.x, c.white, c.due,",
  '匯出第一張表的資料列有白牌');
ui("          ops.push({ r: aoa.length, c: 12, z: '0.0%' });", '出勤率那一欄的百分比格式往右挪了一格');
ui("          if (!noAtt) eops.push({ r: eaoa.length, c: 11, z: '0.0%' });",
  '第二張表的百分比格式也挪了');
ui("'X', '白牌', '應出席', '出勤率', '影片準時人數'", '第二張表的表頭有白牌');
ui("          [24, 12, 6, 10, 6, 9, 6, 6, 6, 6, 8, 9, 12, 12, 30], eops), '所選比賽');",
  '第二張表的欄寬也多一欄');
ui("          ['白牌（不計入分母）', total.white],", '第三張表有白牌合計');
be('const STATUSES = ["出勤", "請假", "臨時請假", "X", "黃牌", "藍牌", "白牌"];',
  '後端匯出的欄位有白牌');
ui("          '・X ' + c.x + '・白牌 ' + c.white + '，應出席 '", '每一場的文字摘要有白牌');
ui("            total.white + ' 人次是白牌（兩種都不計入分母）", '卡片的註腳有白牌');

/* ══════════ 七、資料庫 ══════════ */
head('七、資料庫');

ok(/check \(status = any \(array\['出勤', '請假', '臨時請假', 'X', '黃牌', '藍牌', '白牌'\]\)\)/.test(mig),
  'CHECK 約束放白牌過');
ok(mig.indexOf("drop constraint if exists attendance_records_status_check") >= 0,
  '先把舊的約束拿掉再加');

/* ══════════ 八、假後端跟得上 ══════════ */
head('八、假後端');

ok(stub.indexOf("status: '白牌'") >= 0, 'stub 有掛白牌的人可以測');
ok(stub.indexOf("var PLACEABLE = ['出勤', '白牌']") >= 0, 'stub 的候選名單也放白牌過');
ok(stub.indexOf('getAttendanceByDate: function (d)') >= 0, 'stub 會回出勤紀錄');

console.log('');
console.log(fail === 0 ? '全部對得上' : (fail + ' 條不對'));
process.exit(fail === 0 ? 0 : 1);
