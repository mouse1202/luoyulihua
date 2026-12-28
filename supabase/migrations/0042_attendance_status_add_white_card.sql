-- 出勤狀態多一個「白牌」，變成七種：出勤／請假／臨時請假／X／黃牌／藍牌／白牌。
--
-- 白牌 ＝ 這一場不計出勤分。
--
-- 跟前面六種都不一樣的兩點，整個設計就是繞著這兩點轉的：
--
--   1. 出勤率上完全不算 —— 分子分母都不進，跟 X 同一邊。
--      黃牌、藍牌是「算應出席、不算出勤」（等於扣分），白牌不是處分。
--
--   2. 排表工具照樣收他。請假、X、黃牌、藍牌的人後端都不送進候選名單，
--      白牌會送 —— 白牌是「這一場他的成績不計」，不是「他不能打」。
--      所以排表側邊欄多一格白牌：人排得進去，指揮要知道誰是白牌。
--      那一格刻意不照幫眾／俱樂部／幫眾&俱樂部拆成三個，跟請假那三格不同；
--      白牌跟身分組無關，拆開只會讓左欄變長、三格各兩三個人。
--
-- 權限：幫眾自己設得動（跟出勤、請假同一組），俱樂部不給。
-- 使用者明確要求「白牌設定為幫眾也能選的」。
--
-- 同時要改的地方（跟 0023 加黃牌、0026 加藍牌時同一組）：
--   index.html  ATTENDANCE_STATUS_OPTIONS、ATT_STATUS_PERM、BULK_KEEP_STATUSES、
--               統計多一個「白牌數」框、.attendance-row-white 底色、
--               ROSTER_POOL_STATUSES（新的，白牌照樣排得進去）、
--               排表左欄的白牌窗格、出勤率那一頁的欄位與三張匯出表
--   index.ts    ATT_STATUS_PERM、STATS_MARK（出勤率用的一字元代號 W）、
--               allowedLevelsForStatus 的退路、匯出的 STATUSES、
--               getRosterAttendeesForDate（要放白牌過）
--
-- 沒有放進 CLERK_LOCKED_ALLOWED：白牌是事前就知道的事，不像藍牌那樣
-- 比賽當下才發生、記的時候已經過了調整截止時間。

alter table public.attendance_records
  drop constraint if exists attendance_records_status_check;

alter table public.attendance_records
  add constraint attendance_records_status_check
  check (status = any (array['出勤', '請假', '臨時請假', 'X', '黃牌', '藍牌', '白牌']));

-- sort_order 7 接在 0030 那六項後面。出勤系統那一組從 10 起跳，插得進去。
insert into public.role_permissions
  (perm_key, grp, label, admin, clerk, member, club, commander, sort_order) values
  ('att_st_white', '出勤類別', '設「白牌」', true, true, true, false, true, 7)
on conflict (perm_key) do nothing;
