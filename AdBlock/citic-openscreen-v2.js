// 中信银行开屏图拦截 v2（QX script-response-body）
// 原理：autoload.bank.ecitic.com 预下载全屏开屏图（1500x3248 / 750x1624，比例≈2.16）
// 解析图片真实尺寸，宽>=750 且高宽比>2.0 的全屏图返回 404，首页图标/banner 放行
// 未经手机实测；清中信缓存后首次打开验证
(function () {
  const bytes = $response.bodyBytes || null;
  let w = 0, h = 0;
  if (bytes && bytes.length > 24) {
    // PNG: IHDR 宽高在偏移 16/20，大端
    if (bytes[0] === 0x89 && bytes[1] === 0x50) {
      w = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
      h = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
    } else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      // JPEG: 扫描 SOF0/SOF2 标记取高宽
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const marker = bytes[i + 1];
        if (marker === 0xc0 || marker === 0xc2) {
          h = (bytes[i + 5] << 8) | bytes[i + 6];
          w = (bytes[i + 7] << 8) | bytes[i + 8];
          break;
        }
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        if (len < 2) break;
        i += 2 + len;
      }
    }
  }
  if (w >= 750 && h / w > 2.0) {
    $done({ status: "HTTP/1.1 404 Not Found", headers: { "Content-Type": "text/plain" }, body: "" });
  } else {
    $done({});
  }
})();
