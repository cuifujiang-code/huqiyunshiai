#!/bin/bash
echo "=== supabase 样本 GET Content-Type + 大小 + 魔数 ==="
grep 'mvcdpeddwugpenvsegim.supabase.co' /tmp/img_urls.txt | head -8 | while IFS= read -r u; do
  ct=$(curl -s -o /tmp/_probe_img.bin -w '%{http_code}|%{content_type}|%{size_download}' -m 20 "$u")
  magic=$(head -c 8 /tmp/_probe_img.bin | xxd -p)
  echo "$ct | magic=$magic | ${u##*/}"
done
echo "=== 本站样本 GET 对照 ==="
grep 'huqiyunshiai.online' /tmp/img_urls.txt | head -3 | while IFS= read -r u; do
  ct=$(curl -s -o /tmp/_probe_img.bin -w '%{http_code}|%{content_type}|%{size_download}' -m 20 "$u")
  magic=$(head -c 8 /tmp/_probe_img.bin | xxd -p)
  echo "$ct | magic=$magic | ${u##*/}"
done
