# GCAN Factory Commander

安裝程式包含 Windows x64 Electron 與現有 `/factory` 頁面的 Next.js 正式伺服器。安裝完成後可由開始功能表啟動，伺服器會選擇可用的本機連接埠，並在應用程式關閉時停止。安裝後的電腦無需另裝 Node.js 或手動執行開發伺服器。

## 建置與驗證

在有 Git、Node.js 24 和 npm 的 Windows x64 環境，從倉庫根目錄執行：

```powershell
npm --prefix desktop ci
npm --prefix desktop test
npm --prefix desktop run dist:win
.\desktop\windows-smoke.ps1 -Installer desktop/dist/GCAN-Factory-Commander-0.1.0-x64-Setup.exe
```

`dist:win` 在暫存目錄建置 Next.js standalone，再封裝 Windows x64 NSIS。輸出位於 `desktop/dist`。測試會以目前 Windows 帳號安裝到隔離的暫存目錄，驗證 Factory 畫面和關閉後的伺服器狀態，再執行解除安裝。Installer 採每位使用者安裝，目前為未簽章建置。

開發人員也可先執行 `npm --prefix desktop run build:server`，再用 `npm --prefix desktop start` 測試正式伺服器及 Electron。桌面啟動日誌保存在 Electron 使用者資料目錄的 `factory-desktop.log`。

建置僅複製正式伺服器所需、已由 Git 追蹤的來源檔，並使用環境變數允許清單。Electron 頁面保留 context isolation 與 sandbox，停用 Node.js 整合。HTTPS 外部連結交由預設瀏覽器開啟。

## Bridge v1.4

此版本提供原有 `/factory` 工程入口、證據連結和交付流程畫面。Bridge v1.4 的本機端點探索與身分驗證、實際 Worker 健康狀態、任務提交與回執、啟停管理仍待整合。桌面程式沒有另建 SQLite、Worker、Scheduler 或 Coordinator。
