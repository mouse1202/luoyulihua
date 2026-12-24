// 自動補 X 的保險絲。12/21 整份名單被當成新人，補了 2026 筆 X。
// 用法：node prejoincheck.js
var fs = require('fs');
var UI  = 'C:/Users/USER/Desktop/落雨梨花/index.html';
var API = 'C:/Users/USER/Desktop/落雨梨花/supabase/functions/lylhapi/index.ts';
var html = fs.readFileSync(UI, 'utf8');
var api  = fs.readFileSync(API, 'utf8');

var fail = 0;
function ok(cond, what) {
  console.log((cond ? 'OK   ' : 'FAIL ') + what);
  if (!cond) fail++;
}
function has(t, what) { ok(html.indexOf(t) >= 0, what); }
function hasApi(t, what) { ok(api.indexOf(t) >= 0, what); }

/* ── 保險絲的門檻，照後端那一行實跑 ── */
function blocked(addedN, cleanN, trusted) {
  var bulk = addedN >= 10 && addedN * 2 >= cleanN;
  return addedN > 0 && (!trusted || bulk);
}
ok(blocked(90, 90, true), '整份 90 人都被當成新人 → 擋下來（12/21 那次）');
ok(blocked(86, 86, true), '整份 86 人都被當成新人 → 擋下來');
ok(blocked(43, 86, true), '86 人的名單裡 43 個是新人 → 擋下來（剛好一半）');
ok(!blocked(42, 86, true), '86 人裡 42 個新人 → 放行（差一個就到一半）');
ok(!blocked(12, 86, true), '一次加 12 個人 → 放行');
ok(!blocked(9, 10, true), '10 人的小名單加 9 個 → 放行（不到 10 人不管）');
ok(!blocked(1, 86, true), '一次加 1 個人 → 放行（最常見的情況）');
ok(!blocked(0, 86, true), '沒有新人 → 什麼都不做');
ok(blocked(1, 86, false), '讀取對不起來時，就算只有 1 個新人也擋');
ok(!blocked(0, 86, false), '讀取對不起來、但本來就沒有新人 → 不用擋');

/* ── 後端 ── */
hasApi('const { data: wasThere, error: wasErr } = await db.from("roster_members")',
  '那個讀取現在會接住錯誤（本來是全檔唯一沒檢查的）');
hasApi('const hadNamesTrusted = !wasErr && hadNames.size === had;',
  '讀到的人數要跟前面 count 算的對得起來');
hasApi('const bulk = added.length >= 10 && added.length * 2 >= clean.length;',
  '一次補超過半份名單就是讀歪了');
hasApi('if (added.length > 0 && (!hadNamesTrusted || bulk)) {',
  '兩道都過不了就不補 X');
hasApi('preJoin: { labels: 0, written: 0, names: [], blocked: true, why } };',
  '擋下來要回報給前端，不是安靜跳過');
hasApi('`名單存好了，但沒有自動補 X：${why}。`', '擋下來會寫進操作記錄');
// 擋下來不該讓存名單失敗 —— 名單本身是好的
ok(api.indexOf('return { success: true, count: clean.length,\n' +
   '        preJoin: { labels: 0, written: 0, names: [], blocked: true, why } };') >= 0,
   '擋下來仍然回 success: true（名單有存進去）');

/* ── 前端 ── */
has('function lockMemberSaveBtn_(lock)', '有統一的鎖／解鎖');
has('      lockMemberSaveBtn_(true);\n      google.script.run.withSuccessHandler(function (res) {',
  '改名一開始就鎖住按鈕（本來改名那幾秒按鈕是活的）');
ok((html.match(/lockMemberSaveBtn_\(false\);/g) || []).length === 4,
  '四條離開的路都會解鎖（改名失敗、改名連不上、存完、本機預覽）');
ok(html.indexOf("saveBtn.disabled = true;") < 0 && html.indexOf("saveBtn.disabled = false;") < 0,
  '沒有人再直接動 disabled，一律走 lockMemberSaveBtn_');
has('res.preJoin && res.preJoin.blocked', '前端認得「被擋下來」這個回應');
has('⚠ 這次沒有自動補 X：', '會明確告訴使用者這次沒補');

/* ── 資料庫 ── */
var mig = fs.readFileSync(
  'C:/Users/USER/Desktop/落雨梨花/supabase/migrations/0041_roster_members_unique.sql', 'utf8');
ok(mig.indexOf('create unique index if not exists roster_members_category_name_uniq') >= 0,
   '同一份名單不准有兩個同名（交錯插入會直接噴錯，不會安靜壞掉）');
ok(mig.indexOf('on public.roster_members (category, name)') >= 0, '約束是 (名單, 名字)');

console.log('');
console.log(fail === 0 ? '全部對得上' : (fail + ' 條不對'));
process.exit(fail === 0 ? 0 : 1);
