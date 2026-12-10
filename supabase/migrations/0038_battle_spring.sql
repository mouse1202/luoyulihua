-- 2026/11/27 遊戲改版：戰績 CSV 的第三欄從「擊敗」變成「擊敗/清泉」。
--
-- 舊版匯出：  "玩家名字","職業","擊敗",      "助攻","資源",...
-- 新版匯出：  "玩家名字","職業","擊敗/清泉", "助攻","資源",...
--                                  ↑ 值變成 " 24/6" 這種字串
--
-- 前端原本是 parseFloat(" 24/6") → 24，斜線後面那個數字（清泉）從 11/28
-- 那場開始就一路被丟掉。12/10 約戰實測：橫戈 411 擊敗 + 63 清泉、仗劍
-- 448 + 100，清泉佔 13～18%，不是可以忽略的零頭。
--
-- 這裡把清泉獨立存成一欄：
--   * 舊場次 spring 一律 0，所以「擊敗 + 清泉」在舊場次等於原本的擊敗，
--     11/27 之前的數字一個都不會變。
--   * 顯示與統計上的「擊敗」＝ kills + spring（跟遊戲的「擊敗(含清泉)」一致），
--     合併是在 Edge Function 那一層做的，資料庫這邊兩個數字分開存著。
--
-- 另外，同一次改版把第 5 欄「資源」停掉了（整欄 0），但欄位還在、格式沒變，
-- 所以 res 不用動。

alter table public.battle_players
  add column if not exists spring int not null default 0;

-- 寫入函式要跟著多吃一個欄位。其餘邏輯（advisory lock + 先刪後寫同一交易）
-- 跟 0015 完全一樣，這裡只是整份重新宣告一次。
create or replace function public.save_battle_players(
  p_battle_id uuid,
  p_rows      jsonb
) returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_battle_id::text, 0));

  delete from public.battle_players where battle_id = p_battle_id;

  insert into public.battle_players (
    battle_id, side, guild_name, name, job,
    kills, spring, assists, res, pvp, bld, heal, tank, heavy, feather, bone
  )
  select
    p_battle_id,
    case when r ->> 'side' = 'opp' then 'opp' else 'my' end,
    coalesce(btrim(r ->> 'guildName'), ''),
    btrim(r ->> 'name'),
    coalesce(btrim(r ->> 'job'), ''),
    round(coalesce((r ->> 'kills')::numeric, 0))::int,
    round(coalesce((r ->> 'spring')::numeric, 0))::int,
    round(coalesce((r ->> 'assists')::numeric, 0))::int,
    round(coalesce((r ->> 'res')::numeric, 0))::int,
    coalesce((r ->> 'pvp')::numeric, 0),
    coalesce((r ->> 'bld')::numeric, 0),
    coalesce((r ->> 'heal')::numeric, 0),
    coalesce((r ->> 'tank')::numeric, 0),
    round(coalesce((r ->> 'heavy')::numeric, 0))::int,
    round(coalesce((r ->> 'feather')::numeric, 0))::int,
    round(coalesce((r ->> 'bone')::numeric, 0))::int
  from jsonb_array_elements(p_rows) r
  where coalesce(btrim(r ->> 'name'), '') <> '';

  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.save_battle_players(uuid, jsonb)
  from public, anon, authenticated;
