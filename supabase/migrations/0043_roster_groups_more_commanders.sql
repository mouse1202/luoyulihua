/* 一團的指揮欄從「最多 2 個」放寬到「最多 4 個」。

   0040 把指揮欄數存成 roster_groups.commanders，但那時候只有防守團需要
   兩個指揮，所以 check 直接寫死 between 1 and 2，畫面上也沒有任何地方
   能改它 —— 哪一團有幾個指揮，等於是寫在 ROSTER_GROUPS_DEFAULT 裡的設定。

   現在改成每一團都能自己加：團名旁邊的指揮欄後面多一顆「＋」，
   按一下多一欄，最多四欄。多出來的那一欄旁邊有「✕」可以收回去。

   指揮存在 roster_commanders，唯一鍵是 (date_label, session, grp)，
   所以第 n 個指揮的 grp 是：
     n=1  團名
     n=2  團名指揮二
     n=3  團名指揮三
     n=4  團名指揮四
   第一個沿用團名本身，是因為舊資料都是這樣存的，不能動。

   這四個鍵在三個地方要一起處理，漏掉任何一個都會留下幽靈指揮：
     renameRosterGroup   改團名時四筆都要搬
     deleteRosterGroup   刪團時四筆都要刪
     deleteRosterCommander（這次新增）按 ✕ 收掉那一欄時刪掉那一筆

   「團名不能以指揮二結尾」的檢查也跟著擴成 指揮二／指揮三／指揮四 ——
   團名叫「防守團指揮三」的話，它自己的第一個指揮欄就會跟防守團的
   第三個指揮欄撞成同一個 grp。

   指揮分不受影響：一天最多 1 分，算的是「那天有沒有扛指揮」，
   不是扛幾個格子，所以一團開到四個指揮欄也不會有人多拿分。

   舊資料完全不用搬：現有的列 commanders 都是 1 或 2，新的上限只是放寬。 */

alter table public.roster_groups
  drop constraint if exists roster_groups_commanders_check;

alter table public.roster_groups
  add constraint roster_groups_commanders_check
  check (commanders between 1 and 4);
