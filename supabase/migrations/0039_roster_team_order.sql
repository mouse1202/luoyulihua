-- 排表的隊伍改成「每一場自己加」。
--
-- 以前隊伍是寫死在前端的：團一進攻三隊、團二進攻三隊、防守團四隊，
-- 每團每隊固定 6 格，全站共用同一份結構。現在改成每一場（日期＋場次）
-- 自己按＋加隊、隊名自己取、可以刪，所以結構必須存在資料裡。
--
-- 存得起來的原因是：排表本來就「連空格子也寫一列」（6 格全空也有 6 列），
-- 所以「這一團有哪幾隊」這件事其實已經在 roster_slots 裡了，缺的只有順序。
-- 不用另開一張表。
--
-- team_ord：同一隊的 6 列共用一個值，數字小的排前面。
-- 舊資料照原本寫死的順序補上，所以 82 場的畫面順序一格都不會變。

alter table public.roster_slots
  add column if not exists team_ord int not null default 0;

update public.roster_slots
set team_ord = case team
  when '一隊' then 1
  when '二隊' then 2
  when '三隊' then 3
  when '四隊' then 4
  when '五隊' then 5
  when '六隊' then 6
  else 99          -- 不在舊清單上的（如果有）排最後，不要跟第一隊搶
end
where team_ord = 0;

-- 讀取一律照 (團, 隊序, 格號) 來，索引順便補上。
-- 注意：這道要跟上面的 update 分開跑，同一個交易裡 CREATE INDEX 會被
-- 「pending trigger events」擋下來。
create index if not exists idx_roster_slots_order
  on public.roster_slots (date_label, session, grp, team_ord, slot);
