#!/bin/bash
echo "=== SUPABASE 样本 (10) ==="
grep 'mvcdpeddwugpenvsegim.supabase.co' /tmp/img_urls.txt | head -10 | while IFS= read -r u; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -I -m 15 "$u")
  echo "$code | $u"
done
echo "=== 本站样本 (6) ==="
grep 'huqiyunshiai.online' /tmp/img_urls.txt | while IFS= read -r u; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -I -m 15 "$u")
  echo "$code | $u"
done
echo "=== DNS 解析 supabase ==="
getent hosts mvcdpeddwugpenvsegim.supabase.co || echo "DNS_FAIL"
