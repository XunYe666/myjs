// CF 优选测速（Surge 模块版）
// 流程：三段抽候选 -> 逐个钉 IP 测 trace 延迟 -> 前 24 下载测速 ->
//       逐个钉 IP 验证 Worker（普通请求探活，403 淘汰）-> 前 10 上传后台覆盖上次结果
// 注意：JS 环境发不了 WebSocket 升级，Worker 验证是普通 HTTPS 请求近似，
// 精度不如 Python 版的真握手验证，个别节点可能仍连不上。
(function () {
  'use strict';
  var ARG = String(typeof $argument === 'undefined' ? '' : $argument).split('|');
  var PASSWORD = (ARG[0] || '').trim();
  var COUNT = parseInt(ARG[1], 10);
  if (!isFinite(COUNT) || COUNT < 30 || COUNT > 300) COUNT = 90;
  var CIDRS = ['172.64.53.0/24', '108.162.198.0/24', '172.64.229.0/24'];
  var WORKER_HOST = 'vss6.xunye8.dpdns.org';
  var ADMIN_BASE = 'https://' + WORKER_HOST;
  var STATE_KEY = 'CFSpeedTest.state.v1';
  var PIN_SPEED = 'CFSpeedTest.pin.speed';
  var PIN_WORKER = 'CFSpeedTest.pin.worker';
  var COLO_COUNTRY = { NRT:'JP',KIX:'JP',ICN:'KR',TPE:'TW',HKG:'HK',SIN:'SG',BKK:'TH',KUL:'MY',CGK:'ID',MNL:'PH',HAN:'VN',SGN:'VN',DEL:'IN',BOM:'IN',SYD:'AU',MEL:'AU',LAX:'US',SJC:'US',SFO:'US',SEA:'US',ORD:'US',DFW:'US',ATL:'US',MIA:'US',IAD:'US',EWR:'US',JFK:'US',LHR:'GB',CDG:'FR',FRA:'DE',AMS:'NL',ZRH:'CH',MAD:'ES',MXP:'IT',ARN:'SE',CPH:'DK',OSL:'NO',HEL:'FI',DUB:'IE' };

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function saveState(s) { try { $persistentStore.write(JSON.stringify(s), STATE_KEY); } catch (e) {} }
  function readState() {
    try { return JSON.parse($persistentStore.read(STATE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function panel(s) {
    var content = s.content || '点面板按钮开始优选测速\n三段抽 ' + COUNT + ' 个候选，测速+验证后自动上传后台';
    return { title: 'CF 优选测速', content: content, style: s.style || 'info' };
  }
  function req(method, url, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var t = Date.now();
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; resolve({ err: 'timeout', status: 0, data: '', ms: Date.now() - t }); }
      }, ((opts.timeout || 5) + 2) * 1000);
      var params = {
        url: url,
        timeout: opts.timeout || 5,
        policy: 'DIRECT',
        insecure: false,
        'auto-redirect': false,
        'auto-cookie': !!opts.cookie,
        'binary-mode': !!opts.binary,
        headers: opts.headers || { 'Cache-Control': 'no-cache', 'Accept-Encoding': 'identity' }
      };
      if (opts.body !== undefined) params.body = opts.body;
      var cb = function (err, res, data) {
        if (done) return;
        done = true; clearTimeout(timer);
        resolve({ err: err ? String(err).slice(0, 90) : null, status: res ? +res.status : 0, data: data, ms: Date.now() - t });
      };
      if (method === 'POST') $httpClient.post(params, cb); else $httpClient.get(params, cb);
    });
  }
  function flushDns() {
    return new Promise(function (r) {
      try { $httpAPI('POST', '/v1/dns/flush', null, function () { r(); }); }
      catch (e) { r(); }
      setTimeout(r, 800);
    });
  }
  function pin(key, ip) {
    $persistentStore.write(ip, key);
    return flushDns().then(function () { return sleep(150); });
  }
  function clearPins() {
    try { $persistentStore.write('none', PIN_SPEED); } catch (e) {}
    try { $persistentStore.write('none', PIN_WORKER); } catch (e) {}
    return flushDns();
  }
  function ipToInt(ip) { return ip.split('.').reduce(function (v, x) { return v * 256 + (+x); }, 0); }
  function intToIp(n) { return [24, 16, 8, 0].map(function (s) { return String(Math.floor(n / Math.pow(2, s)) % 256); }).join('.'); }
  function sample() {
    var per = Math.floor(COUNT / CIDRS.length);
    var out = [];
    CIDRS.forEach(function (cidr, seg) {
      var base = ipToInt(cidr.split('/')[0]);
      var seen = {};
      var got = 0;
      while (got < per) {
        var host = 1 + Math.floor(Math.random() * 254);
        if (seen[host]) continue;
        seen[host] = 1;
        out.push({ ip: intToIp(base + host), seg: seg });
        got++;
      }
    });
    // 打乱顺序，避免同段连续测
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  async function run() {
    var started = Date.now();
    var candidates = sample();
    var results = [];
    saveState({ content: '⏳ 延迟测试中 0/' + candidates.length, style: 'info' });
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      await pin(PIN_SPEED, c.ip);
      var t = await req('GET', 'https://speed.cloudflare.com/cdn-cgi/trace', { timeout: 3 });
      if (t.status === 200 && typeof t.data === 'string') {
        var m = /(?:^|\n)colo=([A-Z]{3})/.exec(t.data);
        results.push({ ip: c.ip, seg: c.seg, latency: t.ms, colo: m ? m[1] : '', mbps: 0 });
      }
      if (i % 10 === 9) saveState({ content: '⏳ 延迟测试中 ' + (i + 1) + '/' + candidates.length + '，已通 ' + results.length, style: 'info' });
    }
    results.sort(function (a, b) { return a.latency - b.latency; });
    var shortlist = results.slice(0, 24);
    saveState({ content: '⏳ 下载测速中（前 ' + shortlist.length + ' 个）', style: 'info' });
    for (var k = 0; k < shortlist.length; k++) {
      var r = shortlist[k];
      await pin(PIN_SPEED, r.ip);
      var d = await req('GET', 'https://speed.cloudflare.com/__down?bytes=524288', { timeout: 8, binary: true });
      var bytes = d.data && d.data.byteLength ? d.data.byteLength : 0;
      if (d.status === 200 && bytes > 0 && d.ms > 0) r.mbps = bytes * 8 / (d.ms / 1000) / 1000000;
    }
    var downloaded = shortlist.filter(function (r) { return r.mbps > 0; });
    downloaded.sort(function (a, b) { return b.mbps - a.mbps || a.latency - b.latency; });

    saveState({ content: '⏳ Worker 验证中（' + downloaded.length + ' 个）', style: 'info' });
    var passed = [];
    for (var v = 0; v < downloaded.length; v++) {
      var cand = downloaded[v];
      await pin(PIN_WORKER, cand.ip);
      var w = await req('GET', ADMIN_BASE + '/', { timeout: 5 });
      cand.workerStatus = w.status;
      if (w.status !== 403 && w.status !== 0) passed.push(cand);
    }
    await clearPins();

    // 总共 10 个，每段至少 1 个
    var chosen = [], chosenIps = {}, covered = {};
    passed.forEach(function (r) {
      if (!covered[r.seg]) { chosen.push(r); chosenIps[r.ip] = 1; covered[r.seg] = 1; }
    });
    for (var q = 0; q < passed.length && chosen.length < 10; q++) {
      if (!chosenIps[passed[q].ip]) { chosen.push(passed[q]); chosenIps[passed[q].ip] = 1; }
    }
    chosen = chosen.slice(0, 10);
    chosen.sort(function (a, b) { return b.mbps - a.mbps || a.latency - b.latency; });
    var lines = chosen.map(function (r) {
      return r.ip + ':443#' + (COLO_COUNTRY[r.colo] || 'CF') + ' ' + (r.colo || '-') + ' ' + Math.round(r.latency) + 'ms';
    });
    var secs = Math.round((Date.now() - started) / 1000);
    var summary = '候选 ' + candidates.length + '，延迟通 ' + results.length + '，下载通 ' + downloaded.length +
      '，Worker 验证过 ' + passed.length + '，选出 ' + lines.length + '（' + secs + 's）';

    if (!lines.length) {
      var fail = { content: '❌ 没有 IP 通过验证，未上传\n' + summary, style: 'error' };
      saveState(fail);
      $notification.post('CF 优选测速', '没有 IP 通过验证，未上传', summary);
      return fail;
    }
    var uploadMsg = '未填后台密码，未上传（结果在面板里）';
    if (PASSWORD && PASSWORD !== '请填后台密码') {
      uploadMsg = await upload(lines);
    }
    var done = {
      content: '✅ ' + uploadMsg + '\n' + summary + '\n' + lines.join('\n'),
      style: 'good'
    };
    saveState(done);
    $notification.post('CF 优选测速', uploadMsg, summary);
    return done;
  }

  async function upload(lines) {
    try {
      var login = await req('POST', ADMIN_BASE + '/login', {
        timeout: 15, cookie: true,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'password=' + encodeURIComponent(PASSWORD)
      });
      var cur = await req('GET', ADMIN_BASE + '/admin/ADD.txt', { timeout: 15, cookie: true });
      if (cur.status !== 200 || typeof cur.data !== 'string' || /<html/i.test(cur.data)) {
        return '上传失败：登录没成功（密码不对？）';
      }
      var existing = cur.data.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
      var pat = /:\d+#[A-Z]{2} [A-Z]{3} \d+ms$/;
      var kept = existing.filter(function (l) { return !pat.test(l); });
      var seen = {};
      kept.forEach(function (l) { seen[l.split('#')[0]] = 1; });
      var added = lines.filter(function (l) { return !seen[l.split('#')[0]]; });
      var merged = kept.concat(added);
      var post = await req('POST', ADMIN_BASE + '/admin/ADD.txt', {
        timeout: 15, cookie: true,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: merged.join('\n')
      });
      if (post.status !== 200) return '上传失败：保存返回 ' + post.status;
      var verify = await req('GET', ADMIN_BASE + '/admin/ADD.txt', { timeout: 15, cookie: true });
      var ok = typeof verify.data === 'string' && added.every(function (l) { return verify.data.indexOf(l.split('#')[0]) >= 0; });
      return '已上传 ' + added.length + ' 行覆盖上次结果，自定义优选共 ' + merged.length + ' 行' + (ok ? '，回读验证通过' : '，回读未确认');
    } catch (e) {
      return '上传失败：' + String(e && e.message || e).slice(0, 60);
    }
  }

  if (typeof $trigger !== 'undefined' && $trigger === 'button') {
    run().then(function (s) { $done(panel(s)); }, function (e) {
      clearPins();
      var s = { content: '❌ 出错：' + String(e && e.message || e).slice(0, 80), style: 'error' };
      saveState(s);
      $done(panel(s));
    });
  } else {
    $done(panel(readState()));
  }
})();
