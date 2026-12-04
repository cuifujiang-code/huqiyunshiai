#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""reconcile_question_figures.py — IR 图题 ↔ question_figures(approved) ↔ 文件 对账/补差（常驻脚本）。

用法（服务器环境变量或参数）：
  python _scripts/reconcile_question_figures.py --ir _eval/round3_acceptance/ir/questions_ir_paper18.json \
    --ssh-key D:\360安全浏览器下载\huaqiyunshiai.pem

动作：
  1) 读 IR，期望 = 有图题及其资产（no, fig_id, sha256, 文件）；
  2) SSH 查生产 DB question_figures 中 approved 记录（按 question_id = uuid5(ir_id) 映射）；
  3) 缺文件 → 上传到 /var/teacher-api/storage/question_figures/；缺记录 → INSERT（approved，docx_extract，confidence 0.95，spec 含 sha256）；
  4) 校验：12 题均有 approved、文件 sha256 全部一致；输出 JSON+Markdown 报告，失败退出码非 0。
"""
import argparse
import hashlib
import json
import os
import sys

try:
    import paramiko
except Exception:  # noqa: BLE001
    print('[fail] 需要 paramiko'); raise SystemExit(2)

REPO = r"E:\华祺云师AI"
DEFAULT_IR = os.path.join(REPO, r"_eval\round3_acceptance\ir\questions_ir_paper18.json")
OUT_DIR = os.path.join(REPO, r"_eval\round3_acceptance\question_figures_backfill")
REMOTE_STORAGE = "/var/teacher-api/storage/question_figures"


def uuid_from(s):
    h = hashlib.md5(str(s).encode()).hexdigest()
    return f"{h[0:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def collect_expected(ir_path):
    ir = json.load(open(ir_path, encoding='utf-8'))
    base = os.path.dirname(ir_path)
    expected = []
    for q in sorted(ir, key=lambda x: int(x['no'])):
        for f in q.get('figures') or []:
            src = f.get('src') or ''
            p = os.path.join(base, src)
            if not src or not os.path.isfile(p):
                continue
            expected.append({'no': int(q['no']), 'ir_id': q['id'], 'fig_id': f['id'],
                             'path': p, 'file': os.path.basename(p),
                             'sha256': hashlib.sha256(open(p, 'rb').read()).hexdigest(),
                             'width': f.get('width'), 'height': f.get('height')})
    return expected


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ir', default=DEFAULT_IR)
    ap.add_argument('--ssh-key', default=r"D:\360安全浏览器下载\huaqiyunshiai.pem")
    ap.add_argument('--host', default='106.54.29.9')
    ap.add_argument('--user', default='ubuntu')
    ap.add_argument('--out', default=os.path.join(OUT_DIR, 'RECONCILE_REPORT.json'))
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)
    expected = collect_expected(args.ir)
    qids = {}
    for e in expected:
        qids.setdefault(e['no'], []).append(e)
    print(f'[expected] {len(expected)} 张图 / {len(qids)} 题')

    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(args.host, username=args.user, key_filename=args.ssh_key, timeout=30,
                look_for_keys=False, allow_agent=False)

    def ex(cmd, timeout=120):
        _in, out, err = cli.exec_command(cmd, timeout=timeout)
        return out.read().decode('utf-8', 'replace'), err.read().decode('utf-8', 'replace')

    # 读 DB 现有 approved（按 qid 聚合）
    db = {}
    o, _ = ex("sudo -u postgres psql -d teacherapi -tA -F $'\\t' -c \"select question_id, seq, coalesce(spec->>'sha256',''), coalesce(image_url,'') from question_figures where status='approved'\"")
    for line in o.splitlines():
        parts = line.split('\t')
        if len(parts) >= 3:
            db[(parts[0], int(parts[1] or 1))] = {'sha256': parts[2], 'image_url': parts[3] if len(parts) > 3 else ''}

    # 远程文件 sha
    o, _ = ex(f"cd {REMOTE_STORAGE} 2>/dev/null && sha256sum * 2>/dev/null")
    remote_sha = {}
    for line in o.splitlines():
        p = line.split()
        if len(p) == 2:
            remote_sha[p[1]] = p[0]

    sftp = cli.open_sftp()
    actions = []
    inserts = []
    seq_of = {}
    for e in expected:
        qid = uuid_from(e['ir_id'])
        seq = seq_of.get(qid, 0) + 1
        seq_of[qid] = seq
        e['_seq'] = seq
        fname = f"{qid}_seq{seq}_{e['file']}"
        remote_path = f"{REMOTE_STORAGE}/{fname}"
        file_ok = remote_sha.get(fname) == e['sha256']
        rec = db.get((qid, seq))
        rec_ok = bool(rec and rec.get('sha256') == e['sha256'])
        if not file_ok:
            tmp = f"/tmp/rec_{e['file']}"
            sftp.put(e['path'], tmp)
            ex(f"sudo mkdir -p {REMOTE_STORAGE} && sudo mv {tmp} {remote_path} && sudo chown ubuntu:ubuntu {remote_path}")
            actions.append({'action': 'upload_file', 'file': fname})
        if not rec_ok:
            spec = json.dumps({'ir_asset_id': e['fig_id'], 'sha256': e['sha256'], 'file': fname}, ensure_ascii=False)
            spec_sql = spec.replace("'", "''")
            url = f"https://huqiyunshiai.online/storage/question_figures/{fname}"
            sql = ("INSERT INTO question_figures(question_id, seq, type, source, status, spec, confidence, issues, image_url, source_file, width, height) "
                   f"VALUES('{qid}',{seq},'geometry','docx_extract','approved','{spec_sql}'::jsonb,0.95,'[]'::jsonb,'{url}','source_18q.docx',{e['width'] or 'NULL'},{e['height'] or 'NULL'}) "
                   "ON CONFLICT DO NOTHING")
            inserts.append(sql + ';')
            actions.append({'action': 'insert_db_queued', 'file': fname})
    if inserts:
        sql_text = '\n'.join(inserts) + '\n'
        with sftp.open('/tmp/qfig_insert.sql', 'w') as f:
            f.write(sql_text)
        o2, err2 = ex("sudo -u postgres psql -d teacherapi -v ON_ERROR_STOP=1 -f /tmp/qfig_insert.sql")
        actions.append({'action': 'insert_db_executed', 'count': len(inserts), 'result': (o2 or err2).strip()[:300]})
    sftp.close()

    # 复核
    o, _ = ex("sudo -u postgres psql -d teacherapi -tA -F $'\\t' -c \"select question_id, seq, coalesce(spec->>'sha256',''), coalesce(image_url,'') from question_figures where status='approved'\"")
    db2 = {}
    for line in o.splitlines():
        parts = line.split('\t')
        if len(parts) >= 3:
            db2[(parts[0], int(parts[1] or 1))] = {'sha256': parts[2], 'image_url': parts[3] if len(parts) > 3 else ''}
    o, _ = ex(f"cd {REMOTE_STORAGE} 2>/dev/null && sha256sum * 2>/dev/null")
    remote_sha2 = {}
    for line in o.splitlines():
        p = line.split()
        if len(p) == 2:
            remote_sha2[p[1]] = p[0]

    questions_ok, files_ok, details = 0, 0, []
    for no, items in sorted(qids.items()):
        q_ok = True
        for e in items:
            qid = uuid_from(e['ir_id'])
            fname = f"{qid}_seq{e['_seq']}_{e['file']}"
            rec = db2.get((qid, e['_seq']))
            r_ok = bool(rec and rec.get('sha256') == e['sha256'])
            f_ok = remote_sha2.get(fname) == e['sha256']
            q_ok = q_ok and r_ok and f_ok
            files_ok += 1 if f_ok else 0
            details.append({'no': no, 'file': fname, 'db_ok': r_ok, 'file_ok': f_ok})
        questions_ok += 1 if q_ok else 0
    report = {'expected_assets': len(expected), 'expected_questions': len(qids),
              'db_approved_questions': questions_ok, 'files_consistent': files_ok,
              'all_ok': questions_ok == len(qids) and files_ok == len(expected),
              'actions': actions, 'details': details}
    json.dump(report, open(args.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in report.items() if k != 'details'}, ensure_ascii=False))
    cli.close()
    if not report['all_ok']:
        sys.exit(1)


if __name__ == '__main__':
    main()
