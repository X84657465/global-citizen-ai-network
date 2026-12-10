# GCAN 公開狀態快照

**查證日期：2026-12-10（Asia/Taipei）**
**查證基準 Main：** `f449260109b7454f275022dcfe6f09d70794d3fb`
**狀態性質：** 有日期的查證快照，不是即時串流。

> **Factory V2 尚未開放共同開發。** 原生排程已實際領取試跑任務並產生補丁；離線測試尚無結果，未發布 Draft PR。

## 工廠試跑與上線條件

| 階段 | 已確認結果 |
| --- | --- |
| 原生排程領取 | [#1179](https://github.com/X84657465/global-citizen-ai-network/issues/1179) 由 [Preflight #2315](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47704023869) 領取，已記錄在 [持久狀態 #100](https://github.com/X84657465/global-citizen-ai-network/issues/100)。 |
| 規劃、補丁與隔離測試 | Ollama 規劃、補丁產生與驗證、依賴安裝已完成。Windows runner 在離線測試階段失聯，未取得測試結論；發布與候選 CI 未執行。 |
| 失敗恢復 | 舊租約已過期，仍待確認由既有流程回收。[Preflight #2320](https://github.com/X84657465/global-citizen-ai-network/actions/runs/48193617763/job/148004044737) 未獲分配 runner，排隊約 24 小時後取消。[Preflight #2322](https://github.com/X84657465/global-citizen-ai-network/actions/runs/48450130265/job/148855991462) 查證時仍未獲分配 Windows runner，尚未開始規劃。 |
| 正式驗收 | 尚無 Draft PR、可信驗收及獨立 QA。須確認原生執行完成、持久狀態可讀回且未重複派工，才能宣告試跑閉環。 |

Windows 隔離驗證 [47594783610](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47594783610) 曾通過 Ollama、隔離執行及 SQLite 重開讀回。它是能力證據，不能取代 #1179 的原生排程驗收。

## Main 與關鍵 PR

| 對象 | 通過的驗證 | 尚未完成 |
| --- | --- | --- |
| Main `f449260` | [Core CI](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47620254428) 成功 | 不代表工廠試跑閉環完成。 |
| [#1025](https://github.com/X84657465/global-citizen-ai-network/pull/1025) · `5a7809a` | [Core CI（含 Ollama 整合）](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47615864009)、[可信候選驗證](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47615863026) 成功 | 受保護 Windows 路徑為 SKIPPED，且未取得獨立核准；未合併。 |
| [#1185](https://github.com/X84657465/global-citizen-ai-network/pull/1185) · `f7fcfd3` | [可信候選驗證](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47636645551) 成功 | [Windows Ollama 重跑](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47636648237/job/146332497034) 已取消，不能算通過；未取得獨立核准，未合併。 |

## 官方網站與 Vercel Production

- [正式網站](https://global-citizen-ai-network.vercel.app) 仍指向 [已就緒的舊部署](https://vercel.com/acmes-projects-3dfbdf35/global-citizen-ai-network/Exn1LCDK14xjz4HET8sGkpnijXxX)（`73f874c`）。本 GitHub 快照不表示官網已更新。
- [已查證的正式部署嘗試](https://vercel.com/acmes-projects-3dfbdf35/global-citizen-ai-network/8joFVFNXdMgHHm55TtuWDy6mGyej)（`8a5f124`）在資源配置階段失敗。確切原因未確認；Preview 結果不能代表 Production。
- 須核對正式網域對應的部署已 **READY**、提交 SHA 正確，且健康檢查與關鍵流程通過，才能標記官網已更新。

## 公開資訊更新原則

1. README 與首頁僅展示有日期、可追溯的證據快照，不將靜態卡片描述成即時監控。
2. GitHub Actions、Trusted Admission、Acceptance Gate、獨立 Review 與 Vercel deployment 分開判定。
3. `SKIPPED`、`IN_PROGRESS`、`CANCELLED`、零工作項目、舊 SHA 或作者自審均不得標示為 PASS／ACCEPTED。
4. Factory、產品與工作線成熟度不因文件更新而升級；規劃、候選與正式上線維持不同狀態。
5. 每次公開狀態更新都必須重新讀取 Main、PR HEAD、Run／Job／Review 與 Production deployment。

相關入口：[GitHub Repository](https://github.com/X84657465/global-citizen-ai-network) · [Main Actions](https://github.com/X84657465/global-citizen-ai-network/actions) · [Vercel Production](https://vercel.com/acmes-projects-3dfbdf35/global-citizen-ai-network)

<details>
<summary>歷史證據｜2026-12-05（非當前狀態）</summary>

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
- Candidate HEAD：`a57677c59a58fd4e96456d0cf3187ce411741c96`
- Factory regression [47534182112](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47534182112)、AI Agent Task Preflight [47534181949](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47534181949) 與 Trusted Candidate Admission [47534180377](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47534180377)：**SUCCESS**。
- Core CI [47534182938](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47534182938)：查證時仍 **QUEUED**。
- Factory Local Loop Windows Validation [47534182035](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47534182035)：**SKIPPED**，不可列為通過。
- Acceptance Gate [47534181268](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47534181268)：**FAILURE / HOLD**，原因為 `CI_NOT_SUCCESS`、`REQUIRED_JOB_NOT_SUCCESS`、`FACTORY_RUN_IDENTITY_INVALID`、`FACTORY_NOT_SUCCESS`、`FACTORY_JOB_MISSING`、`APPROVAL_MISSING`。尚未取得目前 HEAD 的完整工廠 E2E、上游 CI 完成後的成功 Gate 或獨立核准。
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

## 其他目前開啟中的工程 PR

- [PR #1076](https://github.com/X84657465/global-citizen-ai-network/pull/1076)：HEAD `a9fd4777a3a5a9c4525e43db5766497a6537454a` 的 Core CI [47532190688](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47532190688) 與 Factory regression [47532190685](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47532190685) 成功；但 base 仍為舊 SHA `e0b94327`，落後目前 main 且 PR 不可合併；Windows Local Loop [47532190702](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47532190702) 為 **SKIPPED**。須先同步目前 main，再重跑精確 SHA 驗收。
- [PR #1149](https://github.com/X84657465/global-citizen-ai-network/pull/1149)：HEAD `9f315ce88ed7abd399c968de886b754b5fbc425e` 的 Core CI [47532895935](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47532895935) 成功；Windows Local Loop [47532895976](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47532895976) 為 **SKIPPED**。此變更尚未接入 #1130 的正式 Gate 工作流程，不能當作已啟用或已驗收。
- [PR #1153](https://github.com/X84657465/global-citizen-ai-network/pull/1153) 是本次 README／官網狀態更新的整合 PR。首頁資訊更新與 Vercel 部署成功是兩項不同結果；此 PR 合併前網站不會因原始碼更新而改變。

## 工廠啟動試跑與正式上線停止線

- Windows 本機驗證 run [47501002622](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47501002622) 完成隔離執行、佇列／Worker、跨執行者 fencing、SQLite 任務寫入後關閉重開讀回，以及一次 Ollama→sandbox 任務。這證明該次測試任務成功，不等於目前 PR HEAD 的完整 Factory E2E。
- Issue [#1134](https://github.com/X84657465/global-citizen-ai-network/issues/1134) 的事件觸發任務 [47534355509](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47534355509) 已在離線測試階段失敗，未發布草稿 PR，任務鎖已釋放。容器缺少 Git，且生成的 ES module 測試使用了 `require`；修補見 [#1154](https://github.com/X84657465/global-citizen-ai-network/pull/1154)。這次不是原生定時排程驗收，工廠尚未開放共同開發。
- Factory 維持「開發中／未正式接受」。正式上線的停止線是：必要 PR 以目前 main 為 base；同一精確 SHA 的核心 CI、Windows 本機閉環／持久化讀回／隔離 E2E、Trusted Admission、Acceptance Gate 都成功；取得非作者獨立核准；通過 main merge audit；並在 Vercel 建立指向該版本的 **READY Production deployment**，且健康檢查與關鍵流程成功。任何 `SKIPPED`、舊 SHA 或 HTTP 200 舊頁面都不能代替這些條件。

## 官方網站與 Vercel Production

- 官方網站入口：[global-citizen-ai-network.vercel.app](https://global-citizen-ai-network.vercel.app)
- 最近查得的 Production deployment：[dpl_8knhQLJT9Wpj4ocRwDyb7cNYGMxT](https://vercel.com/acmes-projects-3dfbdf35/global-citizen-ai-network/8knhQLJT9Wpj4ocRwDyb7cNYGMxT)
- 最近一次 Production 部署嘗試對應 Main commit `e0b943270cfdf99937f2c25f4c00e654bfbc93da`，狀態 **ERROR**，錯誤代碼 `BUILD_FAILED`，錯誤訊息 `Resource provisioning failed`；目前尚無 `c05f0722` 的成功 Production deployment。
- 最近一個查得的 READY Production deployment 是 `dpl_Exn1LCDK14xjz4HET8sGkpnijXxX`，對應舊 SHA `73f874ca`。目前正式網域回應 HTTP 200，但頁面仍顯示 2026-11-23 快照，屬舊版線上內容，不代表這次更新已發布。
- Vercel 專案最近一次部署紀錄亦出現 **ERROR／Resource provisioning failed**；#1153 的 Preview 查詢尚未產生部署。這是平台部署阻塞，不是 Next.js production build 的結果；本機 lint 與 production build 成功仍不能替代 Vercel 部署。
- Production 是否更新，必須以新的 Production deployment 達到 **READY** 並核對其 commit SHA 為準。Preview 成功也不能替代 Production 驗收。

## 公開資訊更新原則

1. README 與首頁僅展示有日期、可追溯的證據快照，不將靜態卡片描述成即時監控。
2. GitHub Actions、Trusted Admission、Acceptance Gate、獨立 Review 與 Vercel deployment 分開判定。
3. `SKIPPED`、`IN_PROGRESS`、`CANCELLED`、零工作項目、舊 SHA 或作者自審均不得標示為 PASS／ACCEPTED。
4. Factory、產品與工作線成熟度不因文件更新而升級；規劃、候選與正式上線維持不同狀態。
5. 每次公開狀態更新都必須重新讀取 Main、PR HEAD、Run／Job／Review 與 Production deployment。

相關入口：[GitHub Repository](https://github.com/X84657465/global-citizen-ai-network) · [Main Actions](https://github.com/X84657465/global-citizen-ai-network/actions) · [Vercel Production](https://vercel.com/acmes-projects-3dfbdf35/global-citizen-ai-network)

</details>
