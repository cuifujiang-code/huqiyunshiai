# W 閲嶆覆閫氱煡锛圛R 宸叉寜鍗板埛棰樺彿閲嶅缓锛?

- IR锛歚E:/鍗庣ズ浜戝笀AI/_eval/round3_acceptance/ir/questions_ir_paper18.json`锛坰ha256 6b4774e4ffba2df8f6832a7cb010c59f470a9fc1e565a2f17ecbb60f4c812128锛?
- 棰樻暟锛?*17**锛?鈥?4銆?6鈥?8锛決15 婧愮己鍙凤紝涓嶉€犻銆佷笉鍗犱綅锛?
- 鍥撅細12 棰樻湁鐪熷疄鍥捐祫浜э紙鍏?13 寮狅紝`assets18/*.jpg`锛屽惈 sha256/瀹介珮锛夛紱鏃犲浘棰?1銆?銆?銆?銆?4
- 鏍￠獙宸茶繃锛氶骞查鍙?=IR.no锛?7/17锛夈€丵18 鍥?240脳239銆佸浘鏁颁笌婧?docx 娈佃惤涓€鑷?
- 璇?W 鐢ㄨ IR 閲嶆覆涓ょ増锛堝師鍗风増/浣滀笟鍗风増锛夛紝鍥惧唴宓?+ 鍩熸洿鏂帮紱娓叉煋鏃舵敞鎰?`stem.text_md` 鑷甫鍗板埛棰樺彿鍓嶇紑锛屾寜闇€鍓ョ鍚庡啀鍔犻鍙?
- 璇︽儏锛歚_eval/round3_acceptance/ir/IR_FIGURE_ASSETS_18Q.md`

## 返工要求（2026-12-04 19:20，预检发现）

1. **双题号必须去掉**：当前四份 docx 每份 17 处，形如 `1. ．已知…`、`1．．已知…`
   —— 渲染器已加题号，但 `stem.text_md` 里的印刷题号标点（`、．.`）未剥除。
   修复：渲染前用 `^\s*\d{1,2}\s*[、．.]+` 把 `stem.text_md` 的印刷题号前缀整段剥掉，再统一加渲染器题号。
2. **作业版题号必须 = 1..17**（当前仍是印刷号 1–14、16–18）；原卷版保持印刷号 1–14、16–18。
3. **学生版答案表必须是单张 2×18**（当前被拆成 3 张表）。
4. 图内嵌与 Q18 240×239 当前已正确（13/13），勿动。

返工完成后通知我，执行：
```powershell
python _scripts\ir_reconcile_render.py --ir _eval\round3_acceptance\ir\questions_ir_paper18.json \
  --original-answer <original_answer.docx> --original-student <original_student.docx> \
  --homework-answer <homework_answer.docx> --homework-student <homework_student.docx>
```