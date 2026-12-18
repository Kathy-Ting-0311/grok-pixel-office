# OpenMausBot Live Control

用 **官方 `openmausbot` CLI** 直接控制本機 OpenMausBot（取代原本的 Grok Bot Live Control + CDP 自動打字）。

預設關閉：`ENABLE_MAUSBOT_LIVE_CONTROL` 不為 `true` 時，不建構 adapter、不註冊路由、不啟動任何 timer。

## 設定（`.env`）

| 設定 | 預設 | 作用 |
| --- | --- | --- |
| `ENABLE_MAUSBOT_LIVE_CONTROL` | `false` | `true`（精確）才開啟。 |
| `MAUSBOT_CLI_PATH` | 桌面 App 內建 CLI | `openmausbot` CLI 入口的絕對路徑。預設 `/Applications/OpenMausBot.app/Contents/Resources/server/openmausbot.js`。 |
| `MAUSBOT_PORT` | `8799` | harness port（以 `OMB_PORT` 傳給 CLI）。 |
| `MAUSBOT_SEND_ENABLED` | `true` | 直接下命令；設 `false` 關閉送出（只讀）。 |
| `MAUSBOT_AGENT_MAP` | 空 | `"<botId>:<characterId>,…"` 名稱不符時的手動對應。 |

選用調校：`MAUSBOT_MODELS_MS`(60000，模型清單重讀間隔，最小 15000)、`MAUSBOT_POLL_ACTIVE_MS`(10000)、`MAUSBOT_POLL_IDLE_MS`(15000)、`MAUSBOT_DISCOVERY_MS`(300000)、`MAUSBOT_CLI_TIMEOUT_MS`(15000)、`MAUSBOT_MAX_FAILURES`(3)、`MAUSBOT_AUTO_RECONNECT`(true，`off-error` 後每 `MAUSBOT_RECOVER_MS` 探測 `/api/health`，OpenMausBot 回應即自動重新連線；只讀，不重送任何訊息)、`MAUSBOT_RECOVER_MS`(15000，5000–600000)、`MAUSBOT_INITIAL_LIMIT`(50)、`MAUSBOT_START_PAUSED`(false)。

## 行為

- 透過 CLI 唯讀同步 Bot 名單與對話（`bots --json`、`messages <bot> --json`），一次一個呼叫，失敗指數退避；連續 `maxFailures` 次或 CLI 遺失／未驗證就自動關閉，直到 Reconnect。
- **直接下命令**：`POST /api/live-control/send` → CLI `send <bot> <text> --send-id <id>`。`--send-id` 讓重送在來源端冪等；`unknown` 結果絕不重送或轉交。
- **中斷**：`POST /api/live-control/interrupt/:id` → CLI `interrupt <bot>`。
- **模型選擇**（見下節）：`GET /api/live-control/models[?refresh=1]` → CLI `models --json`；
  `POST /api/live-control/bots/:id/model {engine, model, effort?}` → CLI `set-model <bot> --model INSTANCE/MODEL [--effort E]`。
- 啟用 Live Control 後預設自動開始同步。設 `MAUSBOT_START_PAUSED=true` 可在啟動時暫停。
- 即時訊息只透過既有 SSE 廣播（訊息本身不寫入資料庫）；每對話保留最後 100 則於記憶體，供 reload 後的 snapshot。
- **圖片／檔案與 Results**：送檔走 `send --message-file`，Bot 的檔案與每輪結果由 `export --task` 同步到 `data/results` 與 `data/workspace`（`MAUSBOT_ARTIFACT_SYNC`）。方法、證據與限制見 [MULTIMEDIA.md](MULTIMEDIA.md)。
- **Quick Create（+ 選單）**：New Chat、New Bot、群組聊天（room）、部門（team）、範本、匯入，都經由 CLI 在 OpenMausBot 建立再讀回。方法、證據與不支援的操作見 [QUICK-CREATE.md](QUICK-CREATE.md)。
- **人員同步**：Bot 名單有增減時，沿用 `rosterSync`/`staffing` 機制（入職／離職、分座位、需要時擴建辦公室）。

## 模型選擇（Model picker）

辦公室的模型選單完全來自本機 OpenMausBot 的 `models --json`，版面沿用 OpenMausBot 自己的 picker：
搜尋框、**Cloud / API keys / Local** 分類（對應 `access` = subscription / api / custom）、依引擎分組
（`Ready` 的引擎在前；`Setup required` 的引擎收合、不能選）、每個模型顯示 Default 標記與 context window，
有 `effortLevels` 的模型下方出現 **Reasoning effort**（Default / Low … Ultra）。

- **出現的位置**：Live MausBot 分頁上方的 **Model**（選了就立刻 `set-model`，跟 OpenMausBot 一樣即時生效），
  以及 **New Bot** 視窗（可選 Agent default，或指定模型與 effort，傳給 `new-bot --model --effort`）。
- **自動跟著 OpenMausBot 更新**：伺服器每 `MAUSBOT_MODELS_MS`（預設 60 秒）重讀一次清單，內容有變就把
  `rev` 加一（`/api/live-control/status` 的 `models.rev`）；開著的 picker 每 10 秒向伺服器的快取確認一次，
  所以在 OpenMausBot 新接上或移除引擎、模型清單改變時，辦公室的選項會自己更新。picker 的 ↻ 按鈕會立刻重讀。
  啟動時（即使是 paused）也會先讀一次，Resume 前就能選模型。
- **防呆**：送出前以「剛重讀的」清單檢查（引擎存在且 Ready、模型在清單內、effort 合法），不合就不呼叫 CLI；
  CLI 自己的拒絕（例如 `model instance is unavailable: kimi`、bot 忙碌中）原文顯示。`set-model` 只「設定」不「新增」，
  重複也無害，但仍然**不會自動重試**；逾時會明說「可能已套用，下次刷新會顯示」。
- **讀取失敗**：保留上一份清單並顯示錯誤，**不計入** Live Control 的失敗次數（不會因此自動關閉）。
- 模型 id 可能含 `/`、`:`、`+`（例：`kimi/kimi-code/k3`、`hermes/auto:anthropic/…`、`codex/gpt-6.2-sol+priority`），
  CLI 以**第一個** `/` 切開 INSTANCE/MODEL；原本 `new-bot` 的檢查會擋掉這些，已改為共用的 `parseModelRef`。

驗證紀錄（2026-12-04，OpenMausBot 0.1.194，隔離 harness：`serve --port 8899 --data-dir <scratch>`，未碰 `~/.openmausbot`）：

| 步驟 | 結果 |
| --- | --- |
| `models --json` | 32 個引擎、165 個模型；Ready：claude、codex、chatgpt（0 個模型，需登入後才列出）、hermes |
| `bots --json` | 每個 bot 帶 `modelSelection {instanceId, model, effort?}` |
| `set-model … --dry-run` | 不驗證，任何 instance 都回 ok → 辦公室必須自己先比對清單 |
| `set-model MausBot --model codex/gpt-6.2-sol --effort high --json` | `success:true`，`bot.modelSelection` 已更新 |
| 不存在 / 未設定的引擎、錯的 effort | exit 2，`{ok:false,error}`（stdout 仍是 JSON，所以 `setModel` 在非零 exit 時也解析 stdout） |
| 辦公室實跑（後端 4359 + Vite 5213 → harness 8899） | picker 顯示 89 個可用模型（Cloud 25 / Local 64）；在 UI 選 Claude Opus 5.5 → CLI `bots --json` 確認為 `claude/claude-opus-5-5` |

限制：ChatGPT plan 這類「Ready 但 0 個模型」的引擎不會出現在清單；Antigravity 的 `variants` 尚未支援（只支援 effort）；
個別 thread（`--task`）的模型不在這次範圍，只改 bot 本身的模型。

## 模組（`backend/src/mausbot/`）

| 檔案 | 作用 |
| --- | --- |
| `config.ts` | 設定；預設關閉。 |
| `../../../shared/mausbotModels.ts` | 模型清單正規化、`INSTANCE/MODEL` 解析、選擇檢查、標籤（前後端與測試共用）。 |
| `cli.ts` | 唯一啟動進程的地方：allowlist argv、無 shell、最小 env（含 `OMB_PORT`，不含任何金鑰）、逾時、輸出上限。 |
| `schemas.ts` | CLI JSON 的寬鬆 zod schema。 |
| `transcript.ts` | 訊息 → `LiveMessage`（role:user=owner、bot 文字=thread-target、activity/digest=placeholder）。 |
| `adapter.ts` | discovery + 輪詢 + `send`/`interrupt` + 退避/auto-off + 模型清單快取（`modelCatalog`/`setModel`）。 |
| `mapping.ts` | 真實 bot → 辦公室角色（名稱比對 + `MAUSBOT_AGENT_MAP`）。 |
| `bridge.ts` | 即時訊息廣播進辦公室 SSE（事件 kind `mausbot-live`）。 |
| `rosterSync.ts` | 人員同步（kv key `source:mausbot-roster`）。 |
| `routes.ts` | `/api/live-control/*`（status/thread/active/reconnect/pause/resume/send/interrupt）。 |
| `desktopRoutes.ts` / `desktopTasks.ts` | 存成成果、手動追蹤任務（`data/mausbot/tasks.json`）。 |

## 測試

```sh
npm run check   # typecheck + lint + unit tests + build（109 tests）
```

- `tests/unit/mausbot.test.ts`：CLI argv/env、transcript 歸因、adapter（discovery/send/sync）、mapping、bridge、rosterSync。
- `tests/unit/mausbot-models.test.ts`：模型清單正規化（真實輸出擷取的 fixture）、`INSTANCE/MODEL` 解析、選擇檢查、`set-model` argv、adapter 快取/rev/失敗不關閉、`setModel`、路由。
- `tests/e2e/mausbot-models.spec.ts`：Live 分頁換模型與 effort、New Bot 指定模型、Refresh、OpenMausBot 新接引擎後 picker 自動出現。
  沒下載 Playwright 瀏覽器時可用本機 Chrome：`PW_CHANNEL=chrome npm run test:e2e`。
- `tests/unit/staff-sync.test.ts`：`reconcileRoster`、`staffing`、`OfficeWorld` 入職/離職。

## 限制

- 只處理 1:1 bot 對話；OpenMausBot 的群組頻道（channels）尚未同步。
- 訊息若需重複讀取，以 message id 去重（全域唯一）。
- 隔離環境的 CLI/harness 需能寫入 OpenMausBot 的家目錄（`~/.openmausbot`、`~/.cursor` 等）；這在沙箱內會被擋，屬環境限制而非整合問題。

## 回滾

整段在 `feature/desktop-bridge` 上實作；`git switch main` 或還原相關 commit 即可（無資料遷移：無 schema 變更）。

### 2026-12-05 模型清單與操作驗證

以 OpenMausBot 0.1.195 的獨立 harness、記憶體 office 資料庫與 Chrome 驗證。比對官方 CLI 清單時發現原本漏了兩筆帶有 `[1m]` 的 Claude 模型。修正後保留 32 個引擎回報的全部 170 筆模型選項，可選狀態依各引擎的連線狀態決定。

在 New Bot 選擇 `claude/claude-opus-5-5[1m]` 建立測試 Bot，再從該 Bot 的 **Live chat → Model** 選擇 `codex/gpt-6.2-sol`。兩次都透過官方 CLI 的 `bots --json` 確認實際設定。此輪驗證涵蓋模型設定，未送出推論請求。模型切換中的送出按鈕和 Enter 快捷鍵均會等待設定完成。

### 同名 Bot 的同步與命令

辦公室從官方 CLI 的 `bots --json` 取得每個 Bot 的完整 ID。讀取對話、送出訊息、中斷及更換模型都使用這個 ID。兩個 Bot 可以保留相同的顯示名稱；重新命名也不會改變命令的目標。連續失敗三次的保護仍適用於實際的連線或讀取失敗。

2026-12-05 以隔離 harness 建立兩個 Maple。按名稱讀取對話重現 exit 2，逐一使用完整 ID 則均成功。瀏覽器回歸測試選擇第二個同名 Bot，確認只讀取該對話，送出的訊息也只出現在該 Bot 的紀錄中。

### 辦公室直接操作與狀態

開啟 Live Control 後，點選人員會直接開啟即時對話。人員清單及對話共用 `status --json` 的快照，依 Bot ID 辨識 working、idle、waiting on you、waiting on teammates、paused、failed。輪詢失敗或引擎版本不支援時顯示狀態無法取得。送出獲確認後可先顯示等待回覆；停止或送出指令均不自動重送。

`MAUSBOT_HEADLESS=true` 允許辦公室在啟動或重新連線時執行官方 `serve --local --no-open --no-pair`。既有服務沿用原本行程。用於隔離測試的 `MAUSBOT_HEADLESS_DATA_DIR` 只傳給新建服務。版面編輯、重播與示範會議仍有各自的用途。

以 Chrome、獨立 port、記憶體 office 資料庫與暫存的官方 OpenMausBot workspace 實測：由辦公室啟動 headless engine，點選測試 Bot，選擇 Codex 並送出一次要求。實際回覆出現在對話中，等待期間 UI 顯示 Waiting for reply → Thinking / working → Idle。第一次冷啟動的驗證未在測試的等候時間內取得名單，第二次以全新的 workspace 完成。無法連線時可在 Settings → Data sources 使用 Reconnect。

### Live chat display

The conversation shows user text and the last bot reply for each turn. Tool activity, digests and entries without an attributed sender stay in the diagnostic transcript. Four dots mark an active turn, with a stationary indicator for reduced-motion preferences. After the engine finishes working, the chat waits for a fresh transcript poll before revealing the reply. There is no animation timeout for long-running turns.

Chrome verification used an isolated office database and a disposable headless bot. The first test workspace did not become ready before the startup deadline. A fresh run confirmed four animated dots during a real send, the final reply, and removal of the indicator. Browser regression coverage also checks mixed activity and text records and a completed turn with private reasoning metadata.

### Employee profiles

Profile edits belong to the office and are keyed by the original OpenMausBot ID. The office saves individual fields in SQLite and queues offline changes on the current device. The original creation date comes from the read-only `bots get ID --json` command and is cached when available. The profile displays Unavailable if the CLI cannot supply a date. Department and bio initially use the synced bot's section and description when provided.

The portrait, Style editor and office character share the same appearance record. The workstation selector uses the existing desk validation and swap logic. In an isolated Chrome run, an office rename and hairstyle/outfit edits survived a reload. A second official CLI read confirmed the original ID, name, creation timestamp and model selection.
