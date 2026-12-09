# GCAN 公開狀態快照

**查證日期：2026-12-09（Asia/Taipei）**  
**查證基準 Main：** `f449260109b7454f275022dcfe6f09d70794d3fb`  
**狀態性質：** 有日期的查證快照，不是即時串流。

> **Factory V2 尚未開放共同開發。** 原生排程已實際領取試跑任務並產生補丁；離線測試尚無結果，未發布 Draft PR。

## 工廠試跑與上線條件

| 階段 | 已確認結果 |
| --- | --- |
| 原生排程領取 | [#1179](https://github.com/X84657465/global-citizen-ai-network/issues/1179) 由 [Preflight #2315](https://github.com/X84657465/global-citizen-ai-network/actions/runs/47704023869) 領取，已記錄在 [持久狀態 #100](https://github.com/X84657465/global-citizen-ai-network/issues/100)。 |
| 規劃、補丁與隔離測試 | Ollama 規劃、補丁產生與驗證、依賴安裝已完成。Windows runner 在離線測試階段失聯，未取得測試結論；發布與候選 CI 未執行。 |
| 失敗恢復 | 舊租約已過期，仍待確認由既有流程回收。[Preflight #2320](https://github.com/X84657465/global-citizen-ai-network/actions/runs/48193617763/job/148004044737) 查證時正在等 Windows runner，尚未開始規劃。 |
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
