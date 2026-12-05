# GCAN 公開狀態快照

**更新日期：2026-12-05（Asia/Taipei）**  
**查證基準 Main：** `c05f0722c3a15bcb180544faec4179ba4c0f4bba`  
**狀態性質：** 有日期的查證快照，不是即時串流。

> 本文件刻意區分程式測試、Trusted Admission、Acceptance Gate、獨立 Review 與 Vercel 部署。PENDING、IN_PROGRESS、SKIPPED、舊 Gate 結果及作者自審均不算正式驗收。

## Main 主線

- Main：`c05f0722c3a15bcb180544faec4179ba4c0f4bba`
- Core CI：Run [47532838575](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47532838575) — **COMPLETED / SUCCESS**。
- Windows Runner 品質關卡及 PostgreSQL／RLS 整合工作成功。
- Windows Ollama/local execution 工作雖然成功，但其中真正的 Planner→Patch→Sandbox→Trusted Oracle 任務步驟被 **SKIPPED**；額外的 Windows Docker／Ollama Factory task lane 亦為 **SKIPPED**。因此不能把 Main Core CI 成功解讀為完整 Factory 端到端閉環已驗收。

## A｜Agent Factory V2 — PR #1025

- 狀態：**OPEN**，尚未合併。
- Base：`c05f0722c3a15bcb180544faec4179ba4c0f4bba`
- Candidate HEAD：`6240707ec7437cedd4b7ec81ae96b014f76b1bcf`
- Factory regression [47533600543](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533600543)：**SUCCESS**。
- AI Agent Task Preflight [47533600567](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533600567)：**SUCCESS**；這不代表被略過的遠端發布／Issue 持久化步驟成功。
- Trusted Candidate Admission [47533598203](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533598203)：**SUCCESS**。
- Core CI [47533600564](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533600564)：查證時為 **IN_PROGRESS**；Windows 品質關卡及候選 TAP 產生／隔離驗證成功，PostgreSQL/RLS 工作仍執行中，Windows Ollama/local execution 工作排隊中。
- Factory Local Loop Windows Validation [47533600571](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533600571)：**SKIPPED**，不可列為通過。
- Acceptance Gate [47533598235](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533598235)：**FAILURE / HOLD**。此 Gate 在 Core CI 尚未完成時評估，出現 CI／必要工作、Admission／Factory run evidence 缺失及 `APPROVAL_MISSING`。尚未取得上游完成後的 Gate 成功結果。
- Review API：61 筆 Review submissions，**0 APPROVED**。GPT-1 技術複核與自動化 COMMENT 不能取代 GPT-3／其他合格獨立 Reviewer 核准。

## Acceptance policy — PR #1130

- 狀態：**OPEN**，尚未合併。
- Base：`c05f0722c3a15bcb180544faec4179ba4c0f4bba`
- Candidate HEAD：`2c4e14d970be7328fc1da67d38655d161cfcdd1e`
- Core CI [47533165738](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533165738)：**COMPLETED / SUCCESS**。
- Trusted Candidate Admission [47533163749](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533163749)：**COMPLETED / SUCCESS**。
- Acceptance Gate [47533163750](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533163750)：**FAILURE**；該 Gate 在 Core CI 完成前執行，不能當作上游完成後的最終 Gate 評估。
- Factory Local Loop Windows Validation [47533165710](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47533165710)：**SKIPPED**。
- Review API：19 筆 Review submissions，**0 APPROVED**。目前尚無本候選 SHA 的正式獨立核准。

## 官方網站與 Vercel Production

- 官方網站入口：[global-citizen-ai-network.vercel.app](https://global-citizen-ai-network.vercel.app)
- 最近查得的 Production deployment：[dpl_8knhQLJT9Wpj4ocRwDyb7cNYGMxT](https://vercel.com/acmes-projects-3dfbdf35/global-citizen-ai-network/8knhQLJT9Wpj4ocRwDyb7cNYGMxT)
- 該部署對應 Main commit `e0b943270cfdf99937f2c25f4c00e654bfbc93da`，狀態 **ERROR**，錯誤代碼 `BUILD_FAILED`，錯誤訊息 `Resource provisioning failed`。
- Vercel 專案資訊回報 `live=false`；本次查證未取得 READY 的 Production deployment。因此本次 README／首頁原始碼更新，不代表正式網站已更新或已恢復服務。
- 本次嘗試為此 PR 建立 Preview 時，Vercel API 回傳 `402 payment_required`，資源代碼 `api-deployments-free-per-day`（當日部署建立量已超過 100 次）。這是 Vercel 部署配額阻塞，不是 Next.js build 的失敗結果；本次尚未取得此 PR 的 Preview deployment。
- Production 是否更新，必須以新的 Production deployment 達到 **READY** 並核對其 commit SHA 為準。Preview 成功也不能替代 Production 驗收。

## 公開資訊更新原則

1. README 與首頁僅展示有日期、可追溯的證據快照，不將靜態卡片描述成即時監控。
2. GitHub Actions、Trusted Admission、Acceptance Gate、獨立 Review 與 Vercel deployment 分開判定。
3. `SKIPPED`、`IN_PROGRESS`、`CANCELLED`、零工作項目、舊 SHA 或作者自審均不得標示為 PASS／ACCEPTED。
4. Factory、產品與工作線成熟度不因文件更新而升級；規劃、候選與正式上線維持不同狀態。
5. 每次公開狀態更新都必須重新讀取 Main、PR HEAD、Run／Job／Review 與 Production deployment。

相關入口：[GitHub Repository](https://github.com/X84657465/global-citizen-ai-network) · [Main Actions](https://github.com/X84657465/global-citizen-ai-network/actions) · [Vercel Production](https://vercel.com/acmes-projects-3dfbdf35/global-citizen-ai-network)
