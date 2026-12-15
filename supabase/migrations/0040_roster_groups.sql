/* 團也變成資料。

   0039 把「隊」從寫死的設定變成資料（roster_slots 本來就連空格子也寫一列，
   所以隊伍結構已經在資料裡了，只缺順序）。團不行用同一招：一個團如果一隊
   都沒有，roster_slots 裡就完全沒有它的痕跡 —— 加了一個團、還沒排人就重整，
   它會整個消失。所以團需要自己的一列。

   一場（日期＋場次）一組團。沒有任何一列的場次 ＝ 還沒動過團，後端回傳預設的
   那三團（團一進攻／團二進攻／防守團），所以過去那 71 場完全不用搬資料，
   畫面也一格都不會變。第一次存檔時那三列才會真的寫進來。

   commanders：這一團有幾個指揮欄。預設 1，防守團是 2（指揮一／指揮二）。
   指揮存在 roster_commanders，鍵是 (date_label, session, grp)：
   第一個指揮的 grp 就是團名，第二個是「團名＋指揮二」。改團名的時候
   這兩筆都要跟著搬，見 Edge Function 的 renameRosterGroup。

   唯一鍵是 (date_label, session, name)：同一場裡不能有兩個同名的團 ——
   roster_slots.grp 存的是團名，撞名的話兩個團的格子會混在一起。 */

create table if not exists public.roster_groups (
  id         bigserial primary key,
  date_label text    not null,
  session    text    not null,
  name       text    not null,
  grp_ord    int     not null default 0,
  commanders int     not null default 1 check (commanders between 1 and 2),
  updated_at timestamptz not null default now(),
  unique (date_label, session, name)
);

create index if not exists idx_roster_groups_order
  on public.roster_groups (date_label, session, grp_ord, id);

/* 跟其他表一樣：開 RLS、不給任何 policy。
   網站沒有 Supabase 帳號系統，anon／authenticated 一律碰不到；
   Edge Function 用的是 service_role，本來就不受 RLS 管。 */
alter table public.roster_groups enable row level security;
