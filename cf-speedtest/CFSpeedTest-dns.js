(function () {
  var ip = '';
  try {
    var key = $domain === 'vss6.xunye8.dpdns.org' ? 'CFSpeedTest.pin.worker' : 'CFSpeedTest.pin.speed';
    ip = String($persistentStore.read(key) || '');
  } catch (e) {}
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(function (x) { return String(+x) === x && +x <= 255; })) {
    return $done({ address: ip, ttl: 1 });
  }
  $done({});
})();
