# CI 工作流（可推送副本）

`.github/workflows/ci.yml` 因当前 GitHub PAT 缺 `workflow` scope，GitHub 拒绝推送。

本目录 `ci/ci.yml` 为同一工作流的可推送副本；启用方式（任选其一）：
1) 用带 `workflow` scope 的 PAT 将本文件复制回 `.github/workflows/ci.yml` 并推送；
2) 或把本文件作为独立 CI 仓库的 workflow 引用（如 `ci` 仓库），主仓库只在 README 引用。

工作流内容：Python compileall + Node 入口语法检查（paper/render、paper/diagnose、diagnoseService、questionFiguresStore、agentBoard）。
