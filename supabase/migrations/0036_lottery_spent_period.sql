/* 扣掉的球要分期，不能一本總帳算到底。

   0035 把「已抽掉幾顆」做成一個人一列、一個數字，那是錯的：
   抽獎是隔月抽前一個月的獎，每個月的分數本來就不一樣，上個月中獎
   不該把這個月的球扣掉。原本的做法會讓 11 月中過獎的人，12 月的球
   平白少掉 ——「跟哪個月無關」是我當時的誤解，不是需求。

   期別＝抽的是哪個月（例如 2026-11）。場次怎麼勾、身分組怎麼選都不影響：
   同一個月分好幾次抽，都是同一本帳；換一個月就是全新的一本。

   這張表 0035 建好之後前端還沒上線，一列資料都沒有，所以直接重建，
   不用搬資料。 */

drop function if exists public.lottery_spend(text[]);
drop table if exists public.lottery_spent;

create table public.lottery_spent (
  period     text    not null,              -- 哪一期，例如 2026-11
  name       text    not null,
  spent      integer not null default 0 check (spent >= 0),
  updated_at timestamptz not null default now(),
  primary key (period, name)
);

alter table public.lottery_spent enable row level security;

/* 一次抽好幾顆的時候同一個人可能被抽中兩次以上，names 裡就會有重覆。
   on conflict 不能在同一個 insert 裡更新同一列兩次（會直接報錯），
   所以先 group by 數一數，一個人只進一列。 */
create or replace function public.lottery_spend(p_period text, names text[])
returns void
language sql
as $$
  insert into public.lottery_spent (period, name, spent, updated_at)
  select p_period, n, count(*)::int, now()
    from unnest(names) as n
   where n <> ''
   group by n
  on conflict (period, name) do update
    set spent = public.lottery_spent.spent + excluded.spent,
        updated_at = now();
$$;

/* 這個函式會改資料。Edge Function 用的是 service_role，本來就過得去；
   把其他人收掉，免得有人拿公開的 anon key 直接打 PostgREST 的 /rpc。 */
revoke execute on function public.lottery_spend(text, text[]) from public;
revoke execute on function public.lottery_spend(text, text[]) from anon;
revoke execute on function public.lottery_spend(text, text[]) from authenticated;

/* 紀錄也記上期別。pool_desc 裡雖然看得到月份，但那是給人讀的一句話；
   要查「這一期抽過誰」得有一個能比對的欄位。 */
alter table public.lottery_draws
  add column if not exists period text not null default '';
