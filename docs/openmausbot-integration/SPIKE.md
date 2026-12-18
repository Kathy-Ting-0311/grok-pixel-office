# Spike：以 OpenMausBot 替換 Grok Bot Live Control 的「直接控制」驗證

日期：2026-12-04。狀態：**已完成實作**（見同目錄 [README.md](README.md)）；本文件保留 spike 的驗證紀錄。

## 目的

驗證能否用 **OpenMausBot 官方 CLI** 直接控制本機 OpenMausBot（下命令 → 執行 → 回覆），
以取代目前 Grok Bot Live Control 的 patched CLI + CDP 自動打字方案。

## 環境事實（本機，唯讀偵察所得）

- OpenMausBot 桌面 App 已安裝：`/Applications/OpenMausBot.app`，版本 **0.1.192**。
- 系統 **Node v26.14.0**（≥24 符合）。npm 11.21.3；無 pnpm、無全域 `openmausbot`。
- 官方 CLI 直接存在 App bundle：`/Applications/OpenMausBot.app/Contents/Resources/server/openmausbot.js`
  （可直接用系統 Node 執行，`node …/openmausbot.js --version` → `0.1.192`，與 App 同版）。
- 引擎 CLI 皆在 PATH：`~/.local/bin/claude`、`~/.local/bin/codex`、`~/.local/bin/cursor`。
- 使用者真實 OpenMausBot 資料在 `~/.openmausbot`（1 個 bot「MausBot」，Chief of Staff；
  預設 `claude/claude-sonnet-5`，其中一個 task 用 `cursor/grok-4.7`）。
- harness 預設跑 `127.0.0.1:8799`；本次 spike 為隔離，改跑 `127.0.0.1:8899`、資料目錄 `/tmp/omb-spike`。

## 方法（隔離、不碰真實資料）

```sh
# 1) 用隔離資料目錄啟動 headless harness（port 8899）
node "/Applications/OpenMausBot.app/Contents/Resources/server/openmausbot.js" \
  serve --port 8899 --data-dir /tmp/omb-spike --no-pair --label pixel-office-spike

# 2) 唯讀驗證連線（全部成功）
OMB_PORT=8899 node …/openmausbot.js doctor --json     # ok:true, status:connected
OMB_PORT=8899 node …/openmausbot.js bots --json        # 回傳預設 bot「MausBot」
OMB_PORT=8899 node …/openmausbot.js models --json      # 引擎/模型目錄

# 3) 下達命令（控制面成立；執行面見下方「環境問題」）
OMB_PORT=8899 node …/openmausbot.js run "MausBot" \
  "Reply with SPIKE_OK only. Do not use any tools." --json --timeout 3m
```

## 結果

### ✅ 已證實：官方 CLI「直接控制」迴路成立（控制面）

| 步驟 | 結果 |
| --- | --- |
| CLI ↔ harness 連線 + 身分 | ✅ `doctor` → `connected`（本機 owner trust，免配對） |
| 讀 bot 名單 | ✅ `bots --json` |
| 讀引擎／模型目錄 | ✅ `models --json`（4 個可用引擎：cursor/claude/codex/chatgpt） |
| 切換模型 | ✅ `set-model "MausBot" --model cursor/auto` |
| 下達命令 → 排入 → 起 turn → 回報結果 | ✅ `run` 完整走完：`started → running → failed(provider_error)`，JSON 內含 job tree、messages、exit code |

換句話說：**送命令、觀察執行、讀回結果**這整條控制鏈用官方 CLI 全部可跑，而且
比 Grok Bot 方案乾淨得多（有 `--json`、exit code、`--send-id` 冪等、`run` 等待完成、
`interrupt` 中斷、`wait_for_conversation`）。

### ⚠️ 未捕捉到「綠燈回覆」，但兩者皆為環境問題，非整合問題

| 引擎 | 失敗原因 | 性質 |
| --- | --- | --- |
| claude（預設） | `401 OAuth access token has expired. Re-authenticate`；Claude 已在此機器登出 | **使用者機器憑證過期**（需重新 `claude` 登入） |
| cursor | `EPERM: mkdir '/Users/huangjianting/.cursor/projects/…'` | **DSH 沙箱**擋住引擎 CLI 寫入家目錄（`~/.cursor`），非 cursor 本身 |

`run` 的回傳結構在兩種失敗下都正確回傳（`provider_error`、job tree、0 tokens），
證明「執行 → 結果回傳」的讀取通道正常；只有引擎進程本身沒能吐字。

## 結論

1. **可行性：成立。** 官方 CLI 已能完整直接控制 OpenMausBot；Grok Bot Live Control 最痛的
   「送出被 409 擋、靠 CDP 打字、要手動防重複送」在 OpenMausBot 上是**第一等公民能力**。
2. **要拿到真實回覆**，需要一個「已登入」的引擎：本機 Claude Code 需重新登入
   （這也會修好使用者真實 OpenMausBot 的 claude 路徑）；或改用 cursor（其 CLI 就緒，
   但需在非沙箱環境跑，讓它能寫 `~/.cursor`）。
3. 未動到任何 production 程式碼；隔離 harness 與 `/tmp/omb-spike` 已清理。

## 下一步（待使用者決定）

- 全面替換：新增 `backend/src/mausbot/`（config/cli/adapter/routes/bridge/rosterSync…），
  沿用現有 `rosterSync`/`staffing`/`desktopRoutes` 等通用機制，刪除 CDP 模組。
- 角色對應：跟隨 OpenMausBot 實際 bot 數量（現有 rosterSync 已能依名單增減辦公室角色）。
- 控制通道：官方 CLI 為主（`--port`/`OMB_PORT`、`--json`、`--send-id`）。
