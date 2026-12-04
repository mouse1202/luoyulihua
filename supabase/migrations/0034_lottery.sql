/* 抽獎。

   球數的來源是出勤率那一頁算出來的分數，一分一顆球 —— 分數本身不存在
   資料庫裡，它是前端從 marks／vids／cmds 當場算的（見 statsCount_），
   所以這裡沒有「球數」這種欄位，只有抽完之後的結果。

   為什麼要存：抽獎一定會有人問「那次到底誰抽的、抽到誰」。口頭講不算數，
   所以每抽出一個人就寫一列，而且把當下的抽獎範圍也一起寫進去 ——
   只記「誰中獎」是沒有用的，別人要問的是「在哪個範圍裡抽的」。

   不存參加者的完整名單：那會隨著名單異動失真，而且一次抽獎可能上百人，
   寫進來只會把表撐大。存人數跟總球數，夠還原當時的中獎機率
   （winner_balls / total_balls 就是他那一次的中獎率）。 */

create table if not exists public.lottery_draws (
  id            bigserial primary key,
  drawn_at      timestamptz not null default now(),
  actor_name    text    not null default '',     -- 誰按的抽獎
  actor_role    text    not null default '',     -- 他當下的身分（管理／文書／指揮）
  winner        text    not null,                -- 誰中獎
  winner_balls  integer not null default 0,      -- 中獎的人有幾顆球
  entrants      integer not null default 0,      -- 這一次有幾個人在池子裡
  total_balls   integer not null default 0,      -- 池子裡總共幾顆球
  score_kind    text    not null default 'total',-- total＝總分 score＝出勤分
  pool_desc     text    not null default ''      -- 當下的篩選條件，人看的那一句
);

create index if not exists lottery_draws_time_idx
  on public.lottery_draws (drawn_at desc);

-- 跟其他資料表一樣：開 RLS、不給任何 policy，只有 Edge Function 的
-- service_role 進得來。前端永遠不直接碰資料庫。
alter table public.lottery_draws enable row level security;

/* 三個權限格子。sort_order 接在「導覽入口」（350–400）後面。

   lot_view 預設跟出勤率（nav_stats）一樣是管理＋文書，這不是隨便挑的：
   這一頁的球數是跟出勤率同一支 getAttendanceStats 拿的，而那支 API 在
   後端綁的權限就是 nav_stats。把 lot_view 開給幫眾而 nav_stats 沒開，
   他點得進來、但讀資料會被後端擋下來，畫面上只會是一片空白。
   要放寬就兩個一起放寬。 */
insert into public.role_permissions
  (perm_key, grp, label, admin, clerk, member, club, commander, sort_order) values
  ('lot_view', '抽獎', '進入抽獎頁',     true, true,  false, false, false, 410),
  ('lot_draw', '抽獎', '按下抽獎',       true, false, false, false, false, 420),
  ('lot_log',  '抽獎', '看抽獎紀錄',     true, true,  false, false, false, 430)
on conflict (perm_key) do nothing;
