/*
联通活动 Cookie 抓取（Quantumult X 重写脚本）

用途：命中 activity.10010.com 请求时，把整串 Cookie 存入持久化变量
UNICOM_COOKIE（BoxJS 可见），供 unicom-grab-50.js 抢券脚本读取。
Cookie 只存手机本地，不上传、不外传；通知只报长度和时间，不报值。

用法：
1. 先在联通 App 切到要抢券的号码（没抢过券的那个）。
2. 启用下面这条重写和 MitM 主机名。
3. 打开联通 App「年终大促」活动页，收到「Cookie 已保存」通知即成功。
4. 抓完立刻禁用这条重写，避免之后切号时被覆盖。

[rewrite_local]
^https://activity\.10010\.com/ url script-request-header https://raw.githubusercontent.com/texing602/QuantumultX/main/Script/check_in/chinaunicom/unicom-cookie.js

[mitm]
hostname = activity.10010.com
*/

const KEY = "UNICOM_COOKIE";
const TIME_KEY = "UNICOM_COOKIE_TIME";

function notify(subtitle, body) {
  if (typeof $notify !== "undefined") $notify("联通 Cookie 抓取", subtitle, body);
}

try {
  const headers = ($request && $request.headers) || {};
  let cookie = "";
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === "cookie") { cookie = headers[k] || ""; break; }
  }
  cookie = String(cookie).trim();

  if (cookie.length >= 50) {
    const old = $prefs.valueForKey(KEY) || "";
    if (cookie !== old) {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const time = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      $prefs.setValueForKey(cookie, KEY);
      $prefs.setValueForKey(time, TIME_KEY);
      notify("Cookie 已保存 ✅", `长度 ${cookie.length}，时间 ${time}。抓完请禁用这条重写，避免切号覆盖。`);
    }
  }
} catch (e) {
  notify("抓取失败 ❌", String(e && e.message ? e.message : e));
}

$done({});
