// 联通云盘开屏广告：清空 openScreen 数组
let body = $response.body;
try {
  let obj = JSON.parse(body);
  if (obj && obj.result && Array.isArray(obj.result.openScreen)) {
    obj.result.openScreen = [];
    body = JSON.stringify(obj);
  }
} catch (e) {}
$done({ body });
