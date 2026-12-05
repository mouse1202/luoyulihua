/* 抽到就扣一顆球。

   球數本身不在資料庫裡 —— 它是前端從出勤的 marks／vids／cmds 當場算的
   （一分一顆球，見 statsCount_）。所以這張表存的不是「他有幾顆」，
   而是「他已經被抽掉幾顆」。前端拿到之後自己相減：
       看得到的球 ＝ max(0, 分數 - 已扣)

   為什麼要存進資料庫，不放瀏覽器：抽獎是公開的事。換一台電腦、換一個
   管理來抽，看到的球數必須是同一份，不然同一個人可以被抽兩次「第一顆」。

   扣的是「這個人」，跟當下篩的是哪個月、哪幾場無關。這是故意的：
   球代表的是他這個人手上還剩幾次機會，不是某個月份的額度。
   切換篩選條件不會讓扣掉的球長回來 —— 要長回來只有「還原所有球」。 */

create table if not exists public.lottery_spent (
  name       text primary key,
  spent      integer not null default 0 check (spent >= 0),
  updated_at timestamptz not null default now()
);

alter table public.lottery_spent enable row level security;

/* 一次抽好幾顆的時候，同一個人可能被抽中兩次以上，names 裡就會有重覆。
   on conflict 不能在同一個 insert 裡更新同一列兩次（會直接報錯），
   所以先 group by 數一數，一個人只進一列。 */
create or replace function public.lottery_spend(names text[])
returns void
language sql
as $$
  insert into public.lottery_spent (name, spent, updated_at)
  select n, count(*)::int, now()
    from unnest(names) as n
   where n <> ''
   group by n
  on conflict (name) do update
    set spent = public.lottery_spent.spent + excluded.spent,
        updated_at = now();
$$;

/* 這個函式會改資料。Edge Function 用的是 service_role，本來就過得去；
   把其他人收掉，免得有人拿公開的 anon key 直接打 PostgREST 的 /rpc。 */
revoke execute on function public.lottery_spend(text[]) from public;
revoke execute on function public.lottery_spend(text[]) from anon;
revoke execute on function public.lottery_spend(text[]) from authenticated;

/* 「還原所有球」是把大家抽掉的球全部還回去，等於把一場抽獎作廢重來。
   抽獎紀錄（lottery_draws）不會跟著消失 —— 那張表只能 insert 跟 select，
   誰在什麼時候還原過，從紀錄跟球數對不上就看得出來。
   所以這一格只給管理，連文書都不給。 */
insert into public.role_permissions
  (perm_key, grp, label, admin, clerk, member, club, commander, sort_order) values
  ('lot_reset', '抽獎', '把扣掉的球還原', true, false, false, false, false, 440)
on conflict (perm_key) do nothing;
