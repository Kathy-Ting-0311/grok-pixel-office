# 多媒體聊天、檔案與 Results 同步（2026-12-05）

本文件記錄方法、證據與限制。全部透過官方 `openmausbot` CLI（0.1.195），不讀 OpenMausBot 私有資料。

## 方法（每項都先以最小實驗證明，再寫進程式）

| 需求 | 方法 | 證據 |
| --- | --- | --- |
| 取得 Bot 產生的檔案 | `export BOT --task TASK --out DIR --json`。回傳 `transcripts[]` 與 `files[]{threadId,messageId,link,file,bytes}`；transcript 內訊息帶 `attachments[]{kind,path,mime,name,source}`、`requestMessageId`、`turnId`。 | 隔離 harness 匯出 `summary.docx`、`sunset.png`（已擷取成 `tests/fixtures/mausbot/export-sample.json`，路徑已替換） |
| 判斷一輪結束 | 每輪以 `kind:'digest'` 訊息結束；失敗時 `digest.error`。輪詢讀到 digest → 觸發 export。 | 實測 digest：`[digest] · tools: Read ×1 · reply: A red circle.` |
| 傳圖片／文件給 Bot | 寫一個暫存 `message.txt`（0600）：文字 + `<attached-image path="…" name="…" />` / `<attached-file …/>`，以 `send BOT --message-file F --json --send-id ID` 送出。Claude 引擎用 Read 工具開檔。 | 貼上紅圈 PNG → 「A red circle.」；貼上夕陽圖 → 「Orange sun over dark blue sea.」；`.txt` 簡報 → 產生 `summary.docx` |
| 能力偵測 | `models --json` 的 `capabilities.images`（每個引擎）。`false` 時辦公室拒絕送圖並說明原因，不送出。 | 單元測試 `refuses images for an engine that reports no image support` |
| 穩定識別 | Result key = `mausbot:<botId>:<taskId>:<requestMessageId>`；檔案 id = `sha256(bot:botId:taskId:messageId:name)` 前 24 碼；上傳檔 = 內容雜湊。刪除留 tombstone，同步不會復活。 | 同一 export 同步兩次 → 1 筆 Result、1 個檔案 |
| 排除「Bot 只是讀過」的圖 | OpenMausBot 會把引擎 Read 過的圖片附在回覆上，標 `fromTool: true`。這些是輸入，不算 Bot 產出，同步時略過。 | 真實測試中第一次把使用者的上傳存成 Bot 檔（UUID 檔名）；修正後再測：Result type `text`、0 個檔案 |

## 真實端對端測試（隔離環境）

- OpenMausBot `serve --port 8899 --local --data-dir <scratch>`，辦公室在 4398/5298，DB、results、workspace 全在暫存目錄；Claude 引擎（claude-sonnet-5-5）。
- 圖片生成：Bot 用 Python 產生 `sunset.png` 並 `attach_file` → 聊天內嵌 256×256 圖片 → 全螢幕檢視 → **Copy image** 讀回剪貼簿為 `image/png` → 下載為有效 PNG → Results 出現 `done / image / 1 file`。
- 貼上圖片 → Bot 正確描述（見上表）。
- 文件：Bot 產生 `report.docx` → 聊天檔案卡 → 下載（ZIP 簽章正確）→ 預覽文字「Pixel Office test / Codename: AMBER-7」。
- 重啟辦公室後端：5 筆 Result、6 個檔案都還在；重新下載的圖片 SHA-256 與先前一致。
- 測試結束後已停止 harness、辦公室與 Vite，暫存資料不保留。

## 限制與注意

- **NODE_PATH**：用 CLI 自行啟動的 `serve` 若缺 `NODE_PATH=/Applications/OpenMausBot.app/Contents/Resources/duckdb/node_modules`，Claude 引擎會報「Cannot find module '@anthropic-ai/claude-agent-sdk'」。桌面 App 啟動的 harness 不受影響。
- **原生圖片生成**：OpenMausBot 的圖片生成需要圖片供應商金鑰，本機未設定；測試中的「生成」是 Bot 用 Python 畫圖再附檔。有金鑰時產出的檔案走同一條 export 路徑。
- **其他引擎**：Codex 用量已達上限（12/6 01:34 重置）、Antigravity 未登入、Hermes 無額度，未能實測；它們的 `capabilities.images` 皆為 `true`，但能否 Read 辦公室路徑未驗證。
- **雲端／沙盒電腦**：Bot 若跑在無法存取本機路徑的電腦上，附件標籤的檔案讀不到；辦公室無法事先得知，會由 Bot 回覆說明。
- 檔案在該輪 digest 出現後才同步；回合中途附的檔案稍後才出現在聊天中。
- Bot API（base64 圖片輸入）存在但需要金鑰，未使用。

## 開關與失敗處理

- `ENABLE_MAUSBOT_LIVE_CONTROL`（總開關）、`MAUSBOT_SEND_ENABLED`、`MAUSBOT_ARTIFACT_SYNC=false`（關閉 export 同步）。
- export 逾時 120 秒；一次一個 export，同一對話的重複觸發會合併；失敗只記錄在 Settings → Storage & Artifacts 的同步狀態，不重試送出、不影響聊天。
- 送出若結果 `unknown`，照舊不重送（`--send-id` 冪等）。暫存 `message.txt` 與 export 資料夾都在 `finally` 刪除。
