// t.me 链接转 tg:// scheme，跳第三方 Telegram 客户端（如 Nagram）
// 前提：官方 Telegram 已删除，否则通用链接会被 iOS 先截走，请求到不了 QX
const url = $request.url;
let m, target = null;
if ((m = url.match(/^https?:\/\/t\.me\/(?:joinchat\/|\+)([\w-]+)/))) {
  target = "tg://join?invite=" + m[1];
} else if ((m = url.match(/^https?:\/\/t\.me\/c\/(\d+)\/(\d+)/))) {
  target = "tg://privatepost?channel=" + m[1] + "&post=" + m[2];
} else if ((m = url.match(/^https?:\/\/t\.me\/([\w]+)(?:\/(\d+))?/))) {
  target = "tg://resolve?domain=" + m[1] + (m[2] ? "&post=" + m[2] : "");
}
if (target) {
  $done({ status: "HTTP/1.1 302 Found", headers: { Location: target } });
} else {
  $done({});
}
