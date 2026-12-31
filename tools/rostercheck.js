/* 排表工具的回歸測試。用法：node tools/rostercheck.js
 *
 * 蓋三次大改：
 *   1. 隊伍自由化 —— 隊不再寫死六隊，自己按 ＋ 加、可以改名、可以刪
 *   2. 團名自訂   —— 團也一樣，而且每一場各自一套
 *   3. 整隊搬家   —— 一隊六個人連框整個搬到別團
 *
 * 這三件事共用同一批前提，踩掉任何一條線上就會壞，而且多半是安靜地壞
 * （資料存進去了，但順序或歸屬是錯的），所以一條一條釘住。
 *
 * 這支只看原始碼和純函式。真的去操作網頁要配 tools/stub.js：
 *     node tools/serve.js --stub
 */
var fs = require('fs');
var vm = require('vm');

var UI = 'C:/Users/USER/Desktop/落雨梨花/index.html';
var API = 'C:/Users/USER/Desktop/落雨梨花/supabase/functions/lylhapi/index.ts';
var STUB = 'C:/Users/USER/Desktop/落雨梨花/tools/stub.js';
var html = fs.readFileSync(UI, 'utf8');
var api = fs.readFileSync(API, 'utf8');
var stub = fs.readFileSync(STUB, 'utf8');

var fail = 0, section = '';
function head(t) { section = t; console.log('\n── ' + t + ' ──'); }
function ok(cond, what) {
  console.log((cond ? 'OK   ' : 'FAIL ') + what);
  if (!cond) fail++;
}
function ui(t, what) { ok(html.indexOf(t) >= 0, what); }
function no(t, what) { ok(html.indexOf(t) < 0, what); }
function be(t, what) { ok(api.indexOf(t) >= 0, what); }
function cnt(t, n, what) {
  var c = html.split(t).length - 1;
  ok(c === n, what + '（' + c + ' 處，要 ' + n + '）');
}
function eq(a, b, what) {
  var same = JSON.stringify(a) === JSON.stringify(b);
  ok(same, what + (same ? '' : '\n       得到 ' + JSON.stringify(a) + '\n       要   ' + JSON.stringify(b)));
}

/* 把 index.html 裡的某一支純函式挖出來，單獨跑 */
function grab(name, ctx) {
  var at = html.indexOf('function ' + name + '(');
  if (at < 0) { ok(false, '找不到 ' + name); return null; }
  var open = html.indexOf('{', at), d = 0, i = open;
  for (; i < html.length; i++) {
    if (html[i] === '{') d++;
    else if (html[i] === '}') { d--; if (d === 0) break; }
  }
  var src = html.slice(at, i + 1);
  var sandbox = Object.assign({}, ctx || {});
  vm.createContext(sandbox);
  new vm.Script(src + '\nthis.__f = ' + name + ';').runInContext(sandbox);
  return sandbox.__f;
}

/* ══════════ 一、團：每一場自己一套，可以改名、可以增刪 ══════════ */
head('一、團');

no('var ROSTER_GROUPS = [', '寫死的團清單已經拿掉');
ui('var ROSTER_GROUPS_DEFAULT = [', '只剩「沒排過的場次退回這三團」的預設');
ui('var rosterGroups = ', '目前這一場的團是一個會變的變數');
ui('var ROSTER_MAX_GROUPS = ', '團數有上限');
ui('var ROSTER_GROUP_NAME_MAX = ', '團名有字數上限');
ok(!/[^_]ROSTER_GROUPS[^_]/.test(html.replace(/ROSTER_GROUPS_DEFAULT/g, 'X')),
  '沒有任何地方還在讀舊的 ROSTER_GROUPS');

ui('function rebuildRosterGroups_', '團的 DOM 由資料重建，不是寫死在 HTML 裡');
ui('function applyRosterGroups_', '後端回來的團清單會套回畫面');
ui('function collectRosterGroups_', '存檔前把畫面上的團收集起來');
ui('function rosterGroupsKey_', '團結構有沒有變，用一支函式算');
ui('function addRosterGroup', '＋加一團');
ui('function removeRosterGroup', '✕刪團');
ui('function renameRosterGroupUI', '改團名');
ui('function nextGroupName_', '新團自動取名');
ui('function sizeGroupNameInput_', '團名輸入框寬度跟著字數走');

ui("nameInput.className = 'roster-group-name';", '團名是可以直接改的輸入框');
ui("del.className = 'roster-group-del';", '每一團有 ✕');
ui('function createAddGroupButton_', '＋加一團的按鈕');

// 指揮綁在團上，不是綁在隊上。第二個指揮存成「團名指揮二」
ui("'指揮二'", '第二個指揮用「團名指揮二」這個鍵');
be('`${to}${suffix}`', '後端改團名時每一個指揮欄都跟著改');
be('.in("grp", COMMANDER_SUFFIXES.map((s) => `${group}${s}`))', '後端刪團時所有指揮欄一起刪');

// 團退回預設：歷史場次一列 roster_groups 都沒有，不能因此變成沒有團
be('ROSTER_GROUPS_DEFAULT', '後端也有同一份預設');
be('if (!data || data.length === 0) return ROSTER_GROUPS_DEFAULT', '沒有列就退回預設');

/* ══════════ 二、隊：一律空白，自己加 ══════════ */
head('二、隊');

no('columnsPerRow', '舊的固定欄數排版已經拿掉');
ui('function createRosterTeamNode_', '一隊是動態長出來的');
ui('function addRosterTeam', '＋加一隊');
ui('function removeRosterTeam', '✕刪隊');
ui('function renameRosterTeamUI', '改隊名');
ui('function reflowRosterTeams_', '隊的順序重算，寫回 dataset.ord');
ui('function nextTeamName_', '新隊自動給下一個空編號');

// 空白格也要存。一隊六格全空，本身就是「這一團有這一隊」這個資訊
ui('if (!all.length && !groups.length) return;',
  '只有「連一隊都還沒有」才跳過存檔，不是「整張空白就跳過」');
be('team_ord', '隊序存在 roster_slots.team_ord');

/* ══════════ 三、整隊搬家 ══════════ */
head('三、整隊搬家');

ui('function openMoveTeamDialog_', '搬隊的對話框');
ui('function moveRosterTeamTo_', '真的去搬');
ui('function rebindRosterTeamNode_',
  '搬完要重綁按鈕 —— 三顆按鈕在建立時就把團名抓進閉包了');
ui("mv.className = 'roster-team-move';", '每一隊有 ⇄');
ui("'（原本這一團）'", '對話框標出原本在哪一團');

be('moveRosterTeam: async', '後端有搬隊這支');
be('function nextFreeTeamName', '撞名時給下一個空編號');
be('grp: to, team: name, team_ord: maxOrd + 1', '搬過去接在最後面');
be('return { success: false, message: `這一場沒有「${to}」這一團` }', '搬到不存在的團要擋');

// 自動改名要用 showAlertModal。showRosterAutoSaveHint 一秒後會被
// 「已自動儲存」蓋掉，等於沒講
ok(/已經有一隊叫[\s\S]{0,60}所以搬過去的這一隊改名為/.test(html) &&
    /showAlertModal\(to \+ '已經有一隊叫/.test(html),
  '自動改名的通知用 showAlertModal，不會被「已自動儲存」蓋掉');

/* ══════════ 四、存檔 ══════════ */
head('四、存檔');

// saveRoster 只 upsert 不刪。10/31 複製設定蓋掉一整天的排表之後定的規矩
ok((api.match(/payload\.replaceTeams/g) || []).length >= 2,
  '後端唯一的兩處刪除都鎖在 replaceTeams 後面');
ui('groups: groups,', '存檔會把團一起送上去');
ui('rosterBaseline.groupsKey', '團結構變了也要存，哪怕一格都沒動');
ui("if (!rows.length && !commanders.length && !groupsChanged) return;",
  '什麼都沒改就不要打後端');
// 改隊名、刪隊、整隊搬家、改團名、刪團、收指揮欄
cnt('flushPendingRosterSave(date, session);', 6, '離開前先把待存的存完');
// 刪隊、加隊、刪團、加團、⇄、指揮＋、指揮✕
cnt("setAttribute('data-perm', 'roster_save');", 7, '會改資料的按鈕都掛了權限');

// 複製其他天的設定要連團一起複製，不然團名對不上、整份排表會空掉
ui('.getRosterGroups(srcDate, session)', '複製設定會一併取團');
ui('pending = 3', '複製設定是三個請求（格子＋指揮＋團）');

/* ══════════ 五、後端對帳 ══════════ */
head('五、後端');

['saveRoster', 'renameRosterTeam', 'deleteRosterTeam', 'moveRosterTeam',
 'renameRosterGroup', 'deleteRosterGroup'].forEach(function (fn) {
  ok(new RegExp('"' + fn + '"').test(api) || api.indexOf(fn + ':') >= 0,
    fn + ' 存在');
  ok(new RegExp(fn + ':\\s*"admin"').test(api), fn + ' 要管理權限');
});
be('roster_save: ["saveRoster", "renameRosterTeam", "deleteRosterTeam", "moveRosterTeam",',
  'roster_save 這把權限涵蓋六支');

// 一場至少要留一團，不然畫面上連「＋加一團」都掛不上去
be('left ?? []).length <= 1', '刪到剩一團就不准再刪');

/* ══════════ 六、假後端跟得上 ══════════ */
head('六、假後端');

['getRosterWithFallback', 'getRosterGroups', 'saveRoster', 'moveRosterTeam',
 'renameRosterGroup', 'deleteRosterGroup', 'renameRosterTeam', 'deleteRosterTeam']
  .forEach(function (fn) {
    ok(stub.indexOf(fn + ':') >= 0, 'stub.js 有 ' + fn);
  });
ok(stub.indexOf('指揮二') >= 0, 'stub.js 也處理指揮二');
ok(stub.indexOf('nextFreeTeamName') >= 0, 'stub.js 也會自動換隊名');

/* ══════════ 七、純函式 ══════════ */
head('七、純函式');

var teamOrderList_ = grab('teamOrderList_');
if (teamOrderList_) {
  eq(teamOrderList_([
    { group: '守城團', team: '乙', groupOrd: 2, teamOrd: 2 },
    { group: '團二進攻', team: 'X', groupOrd: 1, teamOrd: 1 },
    { group: '守城團', team: '甲', groupOrd: 2, teamOrd: 1 },
    { group: '失蹤團', team: 'Z', teamOrd: 1 }
  ]), ['團二進攻 X', '守城團 甲', '守城團 乙', '失蹤團 Z'],
    '照團序排，團序裡再照隊序；沒有團序的掉到最後');

  eq(teamOrderList_([
    { group: 'B', team: '一', groupOrd: 5, teamOrd: 1 },
    { group: 'A', team: '一', groupOrd: 5, teamOrd: 1 }
  ]), ['B 一', 'A 一'], '團序一樣就照第一次出現的先後，不要每次重載都跳');

  eq(teamOrderList_([
    { group: 'A', team: '一', groupOrd: 1, teamOrd: 1 },
    { group: 'A', team: '一', groupOrd: 1, teamOrd: 1 }
  ]), ['A 一'], '同一隊的六格只算一次');

  eq(teamOrderList_([{ group: '', team: '一' }, { group: 'A', team: '' }]),
    [], '團名或隊名空白的不算');

  eq(teamOrderList_([]), [], '沒有格子就是空的');
}

var nextGroupName_ = grab('nextGroupName_', { ROSTER_MAX_GROUPS: 8 });
if (nextGroupName_) {
  eq(nextGroupName_([]), '新團', '第一個新團叫「新團」');
  eq(nextGroupName_(['新團']), '新團2', '再加一個叫「新團2」');
  eq(nextGroupName_(['新團', '新團2', '新團3']), '新團4', '跳過已經用掉的');
  eq(nextGroupName_(['新團2']), '新團', '中間空出來的會補回去');
}

// 後端的 nextFreeTeamName：搬隊撞名時用
var TEAM_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
function nextFreeTeamName(used) {
  for (var i = 0; i < 20; i++) {
    var nm = i < TEAM_NUM.length ? (TEAM_NUM[i] + '隊') : ('第' + (i + 1) + '隊');
    if (!used[nm]) return nm;
  }
  return '';
}
eq(nextFreeTeamName({}), '一隊', '空的團從一隊開始');
eq(nextFreeTeamName({ 一隊: true }), '二隊', '一隊被佔走就給二隊');
eq(nextFreeTeamName({ 一隊: true, 二隊: true, 三隊: true }), '四隊', '連著被佔走就往後找');
eq(nextFreeTeamName({ 二隊: true }), '一隊', '中間空出來的會補回去');
var full = {}; for (var i = 0; i < 20; i++) full[i < 10 ? TEAM_NUM[i] + '隊' : '第' + (i + 1) + '隊'] = true;
eq(nextFreeTeamName(full), '', '真的滿了就回空字串，讓上層擋下來');

console.log('');
console.log(fail === 0 ? '全部對得上' : (fail + ' 條不對'));
process.exit(fail === 0 ? 0 : 1);
