/* 本機假後端。配 serve.js 用：
 *     node tools/serve.js --stub      →  http://localhost:5173
 *
 * 網頁的每一次後端呼叫最後都是 fetch 到 Edge Function，所以這支就攔 fetch，
 * 用記憶體裡的一份假資料回答。好處是可以在 localhost 真的動手操作排表工具
 * （加團、改名、搬隊、存檔），完全不碰正式資料庫，也不用輸入密碼。
 *
 * 行為刻意照抄後端 index.ts，不然測了也沒意義：
 *   · roster_slots 連空白格都寫一列 —— 「這一團有這一隊」這件事就記在那幾列上
 *   · roster_groups 沒有列就退回三個預設團（歷史場次都是這樣）
 *   · saveRoster 只 upsert、不刪，除非帶 replaceTeams
 *   · 第二欄以後的指揮存成「團名指揮二／三／四」，改團名／刪團要連它們一起處理
 *   · 搬隊撞名就自動換成下一個空編號
 *
 * 重新整理就回到初始資料。window.__STUB 可以從主控台或測試裡直接看內容。
 */
(function () {
  'use strict';

  var API_MARK = '/functions/v1/lylhapi';
  var OWNERS = ['鼠仔丶', '冷語', '淚雨寒'];
  var ME = '冷語';   // 擁有者 → hasPerm_ 一律放行，不必解鎖

  /* 直接假裝已經登入過，省掉每次重整都要走一次登入流程 */
  try {
    var far = String(Date.now() + 86400000 * 365);
    localStorage.setItem('lylh_access_name', ME);
    localStorage.setItem('lylh_password_verified_until', far);
    localStorage.setItem('lylh_export_verified_until', far);
    localStorage.setItem('lylh_commander_verified_until', far);
    localStorage.setItem('lylh_unlock_token', 'stub-token');
  } catch (e) { /* 無痕模式忽略 */ }

  /* ══════════════════ 假資料 ══════════════════ */

  var JOBS = ['鐵衣', '血河', '神相', '素問', '九靈', '碎夢', '龍吟', '玄機', '潮光', '滄瀾'];

  var MEMBERS = [
    ['冷語', '神相'], ['語和', '鐵衣'], ['瑾雪', '血河'], ['梔月', '素問'],
    ['甘瀮涼', '九靈'], ['沐澪', '碎夢'], ['佟葭月', '龍吟'], ['小手斷斷', '玄機'],
    ['肯亞玥魚', '潮光'], ['芙璐', '滄瀾'], ['淚雨寒', '鐵衣'], ['師清漪', '血河'],
    ['神木', '神相'], ['混水', '素問'], ['龜苓膏', '九靈'], ['繽紛樂', '碎夢']
  ].map(function (p) { return { name: p[0], job: p[1], job2: '', squad: '幫眾' }; });

  function K(d, s) { return d + '|' + (s || '1'); }

  // 跟後端的 COMMANDER_SUFFIXES 同一份
  var SUFFIXES = ['', '指揮二', '指揮三', '指揮四'];
  function clampCmd(n) {
    var v = Math.round(Number(n) || 1);
    if (!(v >= 1)) return 1;
    return v > SUFFIXES.length ? SUFFIXES.length : v;
  }

  var GROUPS_DEFAULT = [
    { name: '團一進攻', ord: 1, commanders: 1 },
    { name: '團二進攻', ord: 2, commanders: 1 },
    { name: '防守團', ord: 3, commanders: 2 }
  ];

  // 一隊六格。給了名字的填人，其餘留白 —— 空白格一樣要存在
  function team(grp, name, ord, people) {
    var out = [];
    for (var i = 1; i <= 6; i++) {
      var p = people[i - 1] || null;
      out.push({
        grp: grp, team: name, teamOrd: ord, slot: String(i),
        name: p ? p[0] : '', job: p ? p[1] : '', note: p && p[2] ? p[2] : '',
        isSecond: false
      });
    }
    return out;
  }

  var DB = {
    labels: ['1128幫戰', '1205幫戰', '1212幫戰', '1219幫戰'],
    members: MEMBERS.slice(),
    commanderNames: ['冷語', '語和', '甘瀮涼', '淚雨寒'],
    groups: {},
    slots: {},
    cmds: {},
    // 出勤紀錄。沒列到的人＝沒有紀錄＝視同出勤
    attendance: {
      '1205幫戰': [
        { name: '瑾雪',   job: '血河', status: '白牌' },
        { name: '佟葭月', job: '龍吟', status: '白牌' },
        { name: '龜苓膏', job: '九靈', status: '白牌' },
        { name: '師清漪', job: '血河', status: '請假' },
        { name: '神木',   job: '神相', status: '臨時請假' },
        { name: '混水',   job: '素問', status: 'X' },
        { name: '繽紛樂', job: '碎夢', status: '藍牌' }
      ]
    },
    announcement: '',
    monthTabs: [11, 12],
    deadlines: {}
  };

  /* 1205幫戰：自訂過的一場（三個團，底下 3 隊）*/
  DB.groups[K('1205幫戰', '1')] = GROUPS_DEFAULT.map(function (g) {
    return { name: g.name, ord: g.ord, commanders: g.commanders };
  });
  DB.slots[K('1205幫戰', '1')] = []
    .concat(team('團一進攻', '一隊', 1, [['語和', '鐵衣'], ['冷語', '神相'], ['瑾雪', '血河'], ['梔月', '素問']]))
    .concat(team('團一進攻', '二隊', 2, [['沐澪', '碎夢'], ['佟葭月', '龍吟'], ['小手斷斷', '玄機']]))
    .concat(team('團二進攻', '一隊', 1, [['芙璐', '滄瀾'], ['淚雨寒', '鐵衣']]));
  DB.cmds[K('1205幫戰', '1')] = [
    { grp: '團一進攻', name: '冷語' },
    { grp: '防守團', name: '甘瀮涼' },
    { grp: '防守團指揮二', name: '語和' }
  ];

  /* 1212幫戰：完全沒排過 —— 團要退回三個預設 */

  /* ══════════════════ 跟後端同一套規則 ══════════════════ */

  function getGroups(d, s) {
    var g = DB.groups[K(d, s)];
    if (!g || !g.length) {
      return GROUPS_DEFAULT.map(function (x) {
        return { name: x.name, ord: x.ord, commanders: x.commanders };
      });
    }
    return g.map(function (r, i) {
      return {
        name: String(r.name), ord: Number(r.ord) || (i + 1),
        commanders: clampCmd(r.commanders)
      };
    });
  }

  function getSlots(d, s) {
    var ordOf = {};
    getGroups(d, s).forEach(function (g) { ordOf[g.name] = g.ord; });
    var rows = (DB.slots[K(d, s)] || []).slice();
    rows.sort(function (a, b) {
      return (a.teamOrd - b.teamOrd) || (Number(a.slot) - Number(b.slot));
    });
    return rows.map(function (r) {
      return {
        group: r.grp, team: r.team, slot: r.slot, name: r.name, job: r.job,
        note: r.note, isSecond: !!r.isSecond, teamOrd: Number(r.teamOrd) || 0,
        groupOrd: ordOf[r.grp] === undefined ? 99 : ordOf[r.grp]
      };
    });
  }

  function getCmds(d, s) {
    return (DB.cmds[K(d, s)] || []).map(function (c) {
      return { group: c.grp, name: c.name };
    });
  }

  var TEAM_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  function nextFreeTeamName(used) {
    for (var i = 0; i < 20; i++) {
      var nm = i < TEAM_NUM.length ? (TEAM_NUM[i] + '隊') : ('第' + (i + 1) + '隊');
      if (!used[nm]) return nm;
    }
    return '';
  }

  /* ══════════════════ 各支 API ══════════════════ */

  var H = {
    checkAccessStatus: function (name) {
      return { name: name || ME, status: '已核准', category: '管理', isOwner: true };
    },
    getPermissions: function () {
      return { rows: [], ok: true, locked: false, owners: OWNERS };
    },
    getAllDateLabels: function () { return DB.labels.slice(); },
    addDateLabel: function (label) {
      var l = String(label || '').trim();
      if (!l) return { success: false };
      if (DB.labels.indexOf(l) < 0) DB.labels.push(l);
      return { success: true };
    },
    getAttendanceCandidates: function () {
      return DB.members.map(function (m) {
        return { name: m.name, job: m.job, job2: m.job2, category: 'member', squad: m.squad };
      });
    },
    /* 排得進格子的狀態。白牌要放過去 —— 白牌是「這一場不計分」，
       不是「不能打」。後端的 PLACEABLE 是同一份。 */
    getRosterAttendeesForDate: function (d) {
      var PLACEABLE = ['出勤', '白牌'], st = {};
      (DB.attendance[d] || []).forEach(function (r) { st[r.name] = r.status; });
      return H.getAttendanceCandidates().filter(function (c) {
        return PLACEABLE.indexOf(st[c.name] || '出勤') >= 0;
      });
    },
    getMemberList: function () { return DB.members.slice(); },
    getGuestList: function () { return []; },
    getTrialList: function () { return []; },
    getClubList: function () { return []; },
    getCommanderList: function () {
      return DB.commanderNames.map(function (n) { return { name: n }; });
    },
    getAnnouncement: function () { return { text: DB.announcement }; },
    getMonthTabs: function () { return DB.monthTabs.slice(); },
    getAttendanceDeadline: function (d) { return DB.deadlines[d] || ''; },
    getAttendanceByDate: function (d) { return (DB.attendance[d] || []).slice(); },
    getActivityLog: function () { return []; },
    getRosterActivityLog: function () { return []; },

    getRosterGroups: function (d, s) { return getGroups(d, s || '1'); },
    getRosterByDate: function (d, s) { return getSlots(d, s || '1'); },
    getCommandersByDate: function (d, s) { return getCmds(d, s || '1'); },

    getRosterWithFallback: function (d, sIn) {
      var s = sIn || '1';
      var rows = getSlots(d, s);
      return {
        rows: rows, groups: getGroups(d, s), commanders: getCmds(d, s),
        copiedFrom: null, updatedAt: rows.length ? '剛剛' : ''
      };
    },

    /* 只 upsert，不刪 —— 除非帶 replaceTeams。
       （正式站 10/31 曾經因為複製設定整份被蓋掉，之後就定成這樣。） */
    saveRoster: function (payload) {
      var p = payload || {};
      var d = p.date, s = String(p.session || '1'), k = K(d, s);
      var rows = p.rows || [], cmds = p.commanders || [], groups = p.groups || [];

      if (groups.length) {
        var gList = DB.groups[k] || (DB.groups[k] = []);
        groups.forEach(function (g, i) {
          var nm = String(g.name || '').trim();
          if (!nm) return;
          var cur = gList.filter(function (x) { return x.name === nm; })[0];
          if (!cur) { cur = { name: nm }; gList.push(cur); }
          cur.ord = Math.round(Number(g.ord) || (i + 1));
          cur.commanders = clampCmd(g.commanders);
        });
        if (p.replaceTeams) {
          var keepG = {};
          groups.forEach(function (g) { keepG[String(g.name || '').trim()] = true; });
          DB.groups[k] = gList.filter(function (g) { return keepG[g.name]; });
        }
      }

      if (rows.length) {
        var sList = DB.slots[k] || (DB.slots[k] = []);
        rows.forEach(function (r) {
          var cur = sList.filter(function (x) {
            return x.grp === r.group && x.team === r.team && String(x.slot) === String(r.slot);
          })[0];
          if (!cur) {
            cur = { grp: r.group, team: r.team, slot: String(r.slot) };
            sList.push(cur);
          }
          cur.name = String(r.name || '');
          cur.job = String(r.job || '');
          cur.note = String(r.note || '');
          cur.isSecond = !!r.isSecond;
          cur.teamOrd = Number(r.teamOrd) || 0;
        });
        if (p.replaceTeams) {
          var keepT = {};
          rows.forEach(function (r) { keepT[r.group + '|' + r.team] = true; });
          DB.slots[k] = sList.filter(function (x) { return keepT[x.grp + '|' + x.team]; });
        }
      }

      if (cmds.length) {
        var cList = DB.cmds[k] || (DB.cmds[k] = []);
        cmds.forEach(function (c) {
          var cur = cList.filter(function (x) { return x.grp === c.group; })[0];
          if (!cur) { cur = { grp: c.group }; cList.push(cur); }
          cur.name = String(c.name || '');
        });
        DB.cmds[k] = cList.filter(function (x) { return x.name; });
      }
      return { success: true, updatedAt: '剛剛' };
    },

    renameRosterTeam: function (p) {
      var k = K(p.date, String(p.session || '1'));
      var list = DB.slots[k] || [];
      if (list.some(function (r) { return r.grp === p.group && r.team === p.to; })) {
        return { success: false, message: '這一團已經有一隊叫「' + p.to + '」了' };
      }
      var n = 0;
      list.forEach(function (r) {
        if (r.grp === p.group && r.team === p.from) { r.team = p.to; n++; }
      });
      return { success: true, renamed: n };
    },

    deleteRosterTeam: function (p) {
      var k = K(p.date, String(p.session || '1'));
      var list = DB.slots[k] || [];
      var before = list.length;
      DB.slots[k] = list.filter(function (r) {
        return !(r.grp === p.group && r.team === p.team);
      });
      return { success: true, deleted: before - DB.slots[k].length };
    },

    /* 整隊搬到別團。撞名就自動換成下一個空編號 */
    moveRosterTeam: function (p) {
      var d = p.date, s = String(p.session || '1'), k = K(d, s);
      var from = p.from, to = p.to, tm = p.team;
      if (!d || !from || !to || !tm) return { success: false, message: '缺少必要欄位' };
      if (from === to) return { success: true, moved: 0, team: tm };
      if (!getGroups(d, s).some(function (g) { return g.name === to; })) {
        return { success: false, message: '這一場沒有「' + to + '」這一團' };
      }
      var list = DB.slots[k] || (DB.slots[k] = []);
      var used = {}, maxOrd = 0;
      list.forEach(function (r) {
        if (r.grp !== to) return;
        used[r.team] = true;
        maxOrd = Math.max(maxOrd, Number(r.teamOrd) || 0);
      });
      var name = tm;
      if (used[name]) {
        name = nextFreeTeamName(used);
        if (!name) return { success: false, message: to + '的隊伍已經滿了' };
      }
      var people = [], moved = 0;
      list.forEach(function (r) {
        if (r.grp !== from || r.team !== tm) return;
        r.grp = to; r.team = name; r.teamOrd = maxOrd + 1;
        moved++;
        if (r.name) people.push(r.name);
      });
      return { success: true, moved: moved, team: name, renamed: name !== tm, people: people };
    },

    renameRosterGroup: function (p) {
      var d = p.date, s = String(p.session || '1'), k = K(d, s);
      var from = p.from, to = String(p.to || '').trim();
      if (!to) return { success: false, message: '團名不能空白' };
      var bad = SUFFIXES.filter(function (x) { return x && to.slice(-x.length) === x; })[0];
      if (bad) return { success: false, message: '團名不能用「' + bad + '」結尾' };
      if (getGroups(d, s).some(function (g) { return g.name === to; })) {
        return { success: false, message: '這一場已經有一團叫「' + to + '」了' };
      }
      (DB.groups[k] || []).forEach(function (g) { if (g.name === from) g.name = to; });
      (DB.slots[k] || []).forEach(function (r) { if (r.grp === from) r.grp = to; });
      (DB.cmds[k] || []).forEach(function (c) {
        for (var i = 0; i < SUFFIXES.length; i++) {
          if (c.grp === from + SUFFIXES[i]) { c.grp = to + SUFFIXES[i]; return; }
        }
      });
      return { success: true };
    },

    deleteRosterGroup: function (p) {
      var d = p.date, s = String(p.session || '1'), k = K(d, s);
      var g = p.group;
      var left = getGroups(d, s).filter(function (x) { return x.name !== g; });
      if (left.length < 1) return { success: false, message: '至少要留一團' };
      DB.groups[k] = left.map(function (x) {
        return { name: x.name, ord: x.ord, commanders: x.commanders };
      });
      DB.slots[k] = (DB.slots[k] || []).filter(function (r) { return r.grp !== g; });
      DB.cmds[k] = (DB.cmds[k] || []).filter(function (c) {
        return SUFFIXES.every(function (x) { return c.grp !== g + x; });
      });
      return { success: true };
    },

    // 收掉最後一個指揮欄：真的把那一列刪掉，並把欄數調成 index - 1
    deleteRosterCommander: function (p) {
      var d = p.date, s = String(p.session || '1'), k = K(d, s);
      var g = p.group, idx = Math.round(Number(p.index) || 0);
      if (idx < 2 || idx > SUFFIXES.length) {
        return { success: false, message: '第一個指揮欄不能收掉' };
      }
      var grp = g + SUFFIXES[idx - 1];
      var had = (DB.cmds[k] || []).filter(function (c) { return c.grp === grp; })[0];
      DB.cmds[k] = (DB.cmds[k] || []).filter(function (c) { return c.grp !== grp; });
      (DB.groups[k] || []).forEach(function (x) { if (x.name === g) x.commanders = idx - 1; });
      return { success: true, had: (had && had.name) || '' };
    }
  };

  /* ══════════════════ 攔 fetch ══════════════════ */

  var realFetch = window.fetch.bind(window);
  var calls = [];

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf(API_MARK) < 0) return realFetch(input, init);

    var body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { /* 空的就空的 */ }
    var fn = body.fn, args = body.args || [];
    calls.push({ fn: fn, args: args });

    var out;
    if (fn === 'unlock') {
      out = { ok: true, result: { success: true, token: 'stub-token' } };
    } else if (typeof H[fn] === 'function') {
      try {
        out = { ok: true, result: H[fn].apply(null, args) };
      } catch (e) {
        out = { ok: false, error: '假後端爆了：' + e.message };
        console.error('[stub] ' + fn, e);
      }
    } else {
      // 沒實作的就回一個無害的空值，不要讓整頁卡住
      console.warn('[stub] 沒實作：' + fn);
      out = { ok: true, result: null };
    }

    return Promise.resolve(new Response(JSON.stringify(out), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    }));
  };

  window.__STUB = {
    db: DB,
    calls: calls,
    jobs: JOBS,
    groups: function (d, s) { return getGroups(d, s || '1'); },
    slots: function (d, s) { return getSlots(d, s || '1'); },
    cmds: function (d, s) { return getCmds(d, s || '1'); },
    reset: function () { calls.length = 0; }
  };

  console.log('[stub] 假後端已掛上，登入身分：' + ME + '（擁有者，權限全開）');
})();
