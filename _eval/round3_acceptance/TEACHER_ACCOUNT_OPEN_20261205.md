# 正式教师账号开通 · 2026-12-05

## 账号

| 项 | 值 |
|---|---|
| 手机号 | `18757869725`（规范化 `+8618757869725`） |
| 用户 ID | **`b79848c6-8c18-4c3a-9437-07769d468003`** |
| 角色 | `teacher` |
| 状态 | `confirmed=true`，`is_banned=false`（正常，非测试） |
| 密码 | 初始密码已按要求设置；仅存 **bcrypt**（`$2b$10$…`），不存明文 |
| 开通时间 | **2026-12-05 15:17:33（Asia/Shanghai）** |
| 到期/限额 | 无到期、无使用限制；未标测试 |

## 积分

| 项 | 值 |
|---|---|
| 钱包余额 | **1000** |
| 累计获得 | 1000 |
| 流水来源 | `action=channel_grant`，note=**“崔老师渠道开通”**，ref=`channel:18757869725:20261205` |
| 会员/到期 | free，无到期 |

## 权限

- 常规教师权限：试卷工具箱、组卷、题库等按 teacher 角色开放；
- 未授予管理员、数据导出权限；仅 `role=teacher`；
- 不影响/不关联其他用户。

## 验证结果

| 验证 | 结果 |
|---|---|
| `POST /api/auth/login`（18757869725 / 初始密码） | **200**，返回登录 token |
| `GET /api/wallet/balance` | **200**，balance=**1000** |
| `GET /api/author-bank/questions`（登录态） | **200**，total=50（题库权限正常） |
| `GET /teacher/paper-tools` | **200**（前端可打开） |
| 数据库角色 | teacher，confirmed，is_banned=false |
| 密码哈希前缀 | `$2b$10$`（bcrypt） |

## 代码变更

- `teacher-api/server/authLocal.js`：登录密码校验兼容 bcrypt（`$2a/$2b/$2y`），历史 scrypt 账号不受影响；
- `teacher-api/package.json` / lock：新增 `bcryptjs` 依赖；
- 已部署 `/var/teacher-api` 并重启 `teacher-api`；
- 已安装 bcryptjs 到生产 `/var/teacher-api/node_modules`。

## 备注

- 首次登录建议改密（不强制）；
- 未开通管理员写接口；作者题库写权限仍只有管理员后续开放。
