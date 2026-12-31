/* 一團多個指揮欄（最多四個）。用法：node tools/cmdcheck.js
 *
 * 指揮欄數本來就是「團」自己的資料（roster_groups.commanders），0040 就存了，
 * 只是當時鎖在 1～2，而且畫面上沒地方改 —— 哪一團幾個指揮等於寫死在
 * ROSTER_GROUPS_DEFAULT 裡。0043 放寬到 4，團名旁邊補了「＋／✕」。
 *
 * 這件事會安靜壞掉的地方只有一個，但它很致命：
 * 第 n 欄的 key 是「團名 + 後綴」，而這組 key 散在三個地方 ——
 * 改團名、刪團、收欄位。任何一個漏掉後綴，資料庫就會留下一筆
 * 畫面上看不到、但指揮分照算的幽靈指揮。舊程式碼就是把「指揮二」
 * 直接寫死在那三個地方，所以這裡一條一條釘住它們都改用同一份後綴表。
 *
 * 另一個要釘的是「團名不能以後綴結尾」：一團叫「防守團指揮三」的話，
 * 它自己的第一欄 grp 就等於防守團的第三欄，兩團的指揮會混在一起。
 */
var fs = require('fs');
var vm = require('vm');

var UI = 'C:/Users/USER/Desktop/落雨梨花/index.html';
var API = 'C:/Users/USER/Desktop/落雨梨花/supabase/functions/lylhapi/index.ts';
var MIG = 'C:/Users/USER/Desktop/落雨梨花/supabase/migrations/0043_roster_groups_more_commanders.sql';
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
function st(t, what) { ok(stub.indexOf(t) >= 0, what); }
function no(hay, t, what) { ok(hay.indexOf(t) < 0, what); }
function eq(a, b, what) {
  var same = JSON.stringify(a) === JSON.stringify(b);
  ok(same, what + (same ? '' : '\n       得到 ' + JSON.stringify(a) + '\n       要   ' + JSON.stringify(b)));
}
function cnt(hay, t, n, what) {
  var got = hay.split(t).length - 1;
  ok(got === n, what + (got === n ? '' : '（' + got + ' 處，要 ' + n + '）'));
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

/* ══════════ 一、三邊同一個上限 ══════════ */
head('一、上限四個，三邊要同一個數字');

ui('var ROSTER_MAX_COMMANDERS = 4;', '前端上限是 4');
be('const ROSTER_MAX_COMMANDERS = 4;', '後端上限是 4');
// 只認真正的 DDL，不要認註解裡提到的舊數字
ok(/check \(commanders between 1 and 4\)/.test(mig), '0043 的 check 放寬到 1..4');

ui("var COMMANDER_SUFFIXES = ['', '指揮二', '指揮三', '指揮四'];", '前端的後綴表');
be('const COMMANDER_SUFFIXES = ["", "指揮二", "指揮三", "指揮四"];', '後端的後綴表');
st("var SUFFIXES = ['', '指揮二', '指揮三', '指揮四'];", '假後端的後綴表');
ui("var COMMANDER_LABELS = ['指揮一：', '指揮二：', '指揮三：', '指揮四：'];", '標籤表');

/* 後綴表的長度就是真正的上限。兩個數字對不上的話，最後一欄會拿到
   undefined 後綴，key 變成「團名undefined」—— 存得進去、看不出來、刪不掉。
   這裡從檔案裡把兩邊實際的數字抓出來比，不是比字面。 */
function num(src, re) { var m = src.match(re); return m ? Number(m[1]) : -1; }
function sufLen(src, re) { var m = src.match(re); return m ? m[1].split(',').length : -1; }

var uiMax = num(html, /var ROSTER_MAX_COMMANDERS = (\d+);/);
var uiSuf = sufLen(html, /var COMMANDER_SUFFIXES = \[([^\]]*)\]/);
var uiLab = sufLen(html, /var COMMANDER_LABELS = \[([^\]]*)\]/);
var beMax = num(api, /const ROSTER_MAX_COMMANDERS = (\d+);/);
var beSuf = sufLen(api, /const COMMANDER_SUFFIXES = \[([^\]]*)\]/);
var stSuf = sufLen(stub, /var SUFFIXES = \[([^\]]*)\]/);
var migMax = num(mig, /check \(commanders between 1 and (\d+)\)/);
eq([uiMax, uiSuf, uiLab, beMax, beSuf, stSuf, migMax], [4, 4, 4, 4, 4, 4, 4],
  '七個數字全部是 4（上限／前後端與假後端的後綴表／標籤表／資料庫約束）');

/* ══════════ 二、key 不能再寫死「指揮二」 ══════════ */
head('二、三個地方都要用後綴表，不能寫死');

// 改團名：後端四個後綴一起搬
be('for (const suffix of COMMANDER_SUFFIXES)', '後端改團名跑過每一個後綴');
be('.eq("grp", `${from}${suffix}`)', '改團名時舊 key 是「團名＋後綴」');
no(api, '`${to}指揮二`', '後端改團名不再寫死指揮二');

// 刪團：後端四個 key 一起刪
be('.in("grp", COMMANDER_SUFFIXES.map((s) => `${group}${s}`))', '後端刪團時所有指揮欄一起刪');
no(api, '[group, `${group}指揮二`]', '後端刪團不再只刪兩個');

// 前端存檔基準：改團名、刪團都要跟著搬／清
ui('if (k === from + COMMANDER_SUFFIXES[i]) { nk = to + COMMANDER_SUFFIXES[i]; break; }',
  '改團名時存檔基準的指揮 key 跟著搬');
ui('if (k === to + COMMANDER_SUFFIXES[i]) { k = from + COMMANDER_SUFFIXES[i]; break; }',
  '重畫之後把填好的指揮放回去（用後綴表對應）');
ui('COMMANDER_SUFFIXES.forEach(function (s) {\n              delete rosterBaseline.commanders[group + s];',
  '刪團時存檔基準的指揮 key 全部清掉');
no(html, "k === from + '指揮二'", '前端改名不再寫死指揮二');
no(html, "delete rosterBaseline.commanders[group + '指揮二'];", '前端刪團不再寫死指揮二');

// 匯出
ui('var cmds = COMMANDER_SUFFIXES.map(function (s) { return cmdMap[group.name + s]; })',
  '匯出排表時四欄指揮都印得出來');
no(html, "[ cmdMap[group.name], cmdMap[group.name + '指揮二'] ]", '匯出不再只看兩欄');

/* ══════════ 三、團名不能以後綴結尾 ══════════ */
head('三、團名不能以後綴結尾');

be('const badSuffix = COMMANDER_SUFFIXES.filter((s) => s && to.endsWith(s))[0];',
  '後端照後綴表擋團名');
no(api, 'if (to.endsWith("指揮二")) return', '後端不再只擋指揮二');
ui('var badSuffix = COMMANDER_SUFFIXES.filter(function (s) {', '前端照後綴表擋團名');
no(html, "if (to.slice(-3) === '指揮二') {", '前端不再只擋指揮二');
st("var bad = SUFFIXES.filter(function (x) { return x && to.slice(-x.length) === x; })[0];",
  '假後端也擋');

/* 後綴第一個是空字串 —— 過濾掉它是關鍵，不然每個團名都會被擋
   （任何字串都 endsWith('')）。 */
var suffixes = ['', '指揮二', '指揮三', '指揮四'];
var bad = function (to) { return suffixes.filter(function (s) { return s && to.slice(-s.length) === s; })[0]; };
eq(bad('防守團'), undefined, '一般團名不會被擋（空後綴有過濾掉）');
eq(bad('防守團指揮二'), '指揮二', '指揮二結尾擋下來');
eq(bad('防守團指揮三'), '指揮三', '指揮三結尾擋下來');
eq(bad('防守團指揮四'), '指揮四', '指揮四結尾擋下來');
eq(bad('指揮'), undefined, '只叫「指揮」不算');

/* ══════════ 四、收一欄要真的刪，不能等存檔 ══════════ */
head('四、收一欄走自己的 API');

ok(/'deleteRosterCommander'/.test(html), '前端 FNS 有 deleteRosterCommander');
be('deleteRosterCommander: async (payload: any) => {', '後端有 deleteRosterCommander');
st('deleteRosterCommander: function (p) {', '假後端也有');

be('if (index < 2 || index > ROSTER_MAX_COMMANDERS) {', '後端擋掉第一欄跟超出範圍的');
be('.update({ commanders: index - 1, updated_at: new Date().toISOString() })',
  '收掉之後欄數也要跟著降');
be('await db.from("roster_commanders").delete()\n      .eq("date_label", date).eq("session", session).eq("grp", grp);',
  '真的刪掉那一列（upsert 只寫不刪，少送不等於刪掉）');

ui('.deleteRosterCommander({', '前端會呼叫它');
ui('group: group, index: n,', '送的是團名＋第幾欄，不是直接送 grp');
ui('if (rosterBaseline) delete rosterBaseline.commanders[key];', '存檔基準也要清掉那一欄');
ui('flushPendingRosterSave(date, session);\n\n        function applyLocally() {\n          setGroupCommanders_(groupDiv, n - 1);',
  '先把待存的送出去，不然它會在刪掉之後才送達又寫回來');

// 有人掛著的時候要先問
ui("who + ' 現在掛在這一欄。收掉之後這一筆指揮記錄會直接刪掉", '那一欄有人時會先跳確認');
ui('if (!who) { go(); return; }', '空的就直接收，不囉嗦');

/* ══════════ 五、＋／✕ 的出現條件 ══════════ */
head('五、＋／✕ 什麼時候該出現');

ui('if (n > 1) {', '✕ 只在兩欄以上才有');
ui('if (n < ROSTER_MAX_COMMANDERS) {', '＋ 到上限就收起來');
ui("del.setAttribute('data-perm', 'roster_save');", '✕ 掛了權限');
ui("add.setAttribute('data-perm', 'roster_save');", '＋ 掛了權限');
cnt(html, "add.onclick = function () { addRosterCommander(groupDiv); };", 1, '＋ 接到 addRosterCommander');
cnt(html, "del.onclick = function () { removeRosterCommander(groupDiv); };", 1, '✕ 接到 removeRosterCommander');

// 標籤：只有一欄時叫「指揮：」，兩欄以上才編號
var rosterCommanderSlots_ = grab('rosterCommanderSlots_', {
  COMMANDER_SUFFIXES: suffixes,
  COMMANDER_LABELS: ['指揮一：', '指揮二：', '指揮三：', '指揮四：'],
  clampCommanders_: grab('clampCommanders_', { ROSTER_MAX_COMMANDERS: 4 }),
});
if (rosterCommanderSlots_) {
  eq(rosterCommanderSlots_({ name: '防守團', commanders: 1 }),
    [{ key: '防守團', label: '指揮：' }], '一欄時標籤不編號，key 就是團名');
  eq(rosterCommanderSlots_({ name: '防守團', commanders: 2 }).map(function (c) { return c.key; }),
    ['防守團', '防守團指揮二'], '兩欄的 key');
  eq(rosterCommanderSlots_({ name: '防守團', commanders: 4 }).map(function (c) { return c.key; }),
    ['防守團', '防守團指揮二', '防守團指揮三', '防守團指揮四'], '四欄的 key');
  eq(rosterCommanderSlots_({ name: '防守團', commanders: 2 }).map(function (c) { return c.label; }),
    ['指揮一：', '指揮二：'], '兩欄以上第一欄改叫「指揮一：」');
  eq(rosterCommanderSlots_({ name: '防守團', commanders: 9 }).length, 4, '超過上限砍到 4');
  eq(rosterCommanderSlots_({ name: '防守團', commanders: 0 }).length, 1, '0 當成 1');
  eq(rosterCommanderSlots_({ name: '防守團' }).length, 1, '沒寫就是 1');
}

var clampCommanders_ = grab('clampCommanders_', { ROSTER_MAX_COMMANDERS: 4 });
if (clampCommanders_) {
  eq([1, 2, 3, 4].map(clampCommanders_), [1, 2, 3, 4], '1..4 原樣通過');
  eq(clampCommanders_(5), 4, '5 砍成 4');
  eq(clampCommanders_(-1), 1, '負的當 1');
  eq(clampCommanders_('3'), 3, '字串也吃（dataset 讀出來是字串）');
  eq(clampCommanders_(undefined), 1, 'undefined 當 1');
  eq(clampCommanders_(2.6), 3, '小數四捨五入');
}

/* ══════════ 六、重畫指揮欄不能把填好的名字弄丟 ══════════ */
head('六、重畫時要接住原本填的名字');

ui('var keep = commanderValues_(groupDiv);', '重畫前先把現在填的存起來');
ui('addCommanderMissingOption_(sel, nm);\n          sel.value = nm;', '接回去，名字不在清單裡也留著');
ui("slot.className = 'roster-commander-slot';", '標籤跟輸入框包成一組（換行時不會從中間斷開）');
ui('.roster-commander-slot {', '那一組有自己的 CSS');

// 欄數存在兩個地方，兩邊要一起改
ui("groupDiv.dataset.commanders = String(v);", '畫面上的 dataset 要改（存檔時讀這個）');
ui('if (i >= 0) rosterGroups[i].commanders = v;', 'rosterGroups 也要改（整份重畫時讀這個）');

/* ══════════ 七、存檔路徑 ══════════ */
head('七、欄數要存得進去');

ui('commanders: clampCommanders_(g.commanders)', '前端讀回來的欄數有夾範圍');
be('commanders: clampCommanders_(g.commanders),', '後端存檔時夾範圍');
be('commanders: clampCommanders_(r.commanders),', '後端讀出來時夾範圍');
no(html, 'Number(g.commanders) === 2 ? 2 : 1', '前端不再鎖在 2');
no(api, '=== 2 ? 2 : 1', '後端不再鎖在 2');
no(stub, '=== 2 ? 2 : 1', '假後端不再鎖在 2');

ui("return g.name + '|' + g.ord + '|' + g.commanders;", '欄數變了算成「團結構有變」，存檔才會送');
ui('setGroupCommanders_(groupDiv, n + 1);\n      scheduleRosterAutoSave();', '按＋之後排一次自動存檔');

/* ══════════ 八、指揮分不受影響 ══════════ */
head('八、指揮分還是一天一分');

be('const cmdOk: Record<string, Record<string, boolean>> = {};', '指揮分用 date_label 當 key');
be('if (!l || !nm) return;', '沒填名字的欄位不算分（空欄不會讓人多拿分）');
ok(api.indexOf('(cmdOk[l] = cmdOk[l] || {})[nm] = true;') >= 0,
  '同一天重複出現直接覆蓋，開到四欄也只算一次');

console.log(fail ? ('\n' + fail + ' 條不對') : '\n全部對得上');
process.exit(fail ? 1 : 0);
