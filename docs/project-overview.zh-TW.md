# Pixel Office 專案介紹

Pixel Office 是一個在你自己電腦上執行的 3D 像素風辦公室。你的 OpenMausBot 會變成小小的方塊人物，在辦公室裡走動、工作、開會和聊天。背後它直接控制本機的 OpenMausBot。

本文件描述的是 `feature/desktop-bridge` 分支的版本。

---

## 一、功能

### A. 3D 辦公室

- **會動的辦公室：** 等角視角的像素風 3D 辦公室。每個 Bot 會在座位上工作、走動、喝咖啡、互相聊天、去找 Chief，也會去開會。走路使用 A* 尋路，會互相避開。
- **點擊 Bot** 可以看到它的資料、目前的任務、任務紀錄和對話。雙擊可以讓鏡頭跟著它。
- **建造模式（按 `B`）：**
  - 從家具目錄放置、移動、旋轉、刪除家具。
  - 鋪地板、建立房間，加牆、窗、門和玻璃。
  - 調整辦公室大小、復原／重做，以及儲存、載入、匯出、匯入佈局。
  - 每次修改都會檢查，東西不會重疊，也不會擋住通往座位和房間的路。
- **造型：** 自訂每個 Bot 的髮型、衣服、眼鏡、帽子、配件、表情和待機動作，有即時 3D 預覽。
- **氣氛：** 四季、日夜循環、雨雪、雲，還有用程式產生的音效（打字聲、腳步聲、咖啡機等）。
- **成長系統：** 純裝飾用的經驗值、金幣、辦公室等級和可解鎖物品。
- **設定：** 畫質低／中／高、像素風開關，以及 FPS 效能顯示。
- **手機和平板：** 兩指縮放、旋轉，點一下選取。

### B. （已移除）用 Grok API（xAI）跟 Bot 聊天

> 此功能已在 2026-12-04 移除。辦公室現在改為直接控制 **OpenMausBot**（見下方 D 節）。

### C. 成果看板（OpenMausBot）

- 在 Live MausBot 分頁把 Bot 的真實回覆「存成成果」，就會進到成果看板。
- 可以搜尋、篩選、釘選、刪除，也能匯出成 `.md` 或 `.zip`。
- （xAI 任務佇列、任務儀表板與完成跳出視窗已於 2026-12-04 移除。）

### D. OpenMausBot Live：直接控制你真正的 OpenMausBot（只能在本機使用）

- **Live MausBot 分頁：** 顯示每個 Bot 在 OpenMausBot 裡的真實對話。真實的回覆也會變成辦公室裡的對話泡泡。
- **選模型：** Live MausBot 分頁和 New Bot 視窗有跟 OpenMausBot 同樣版面的模型選單，列出本機 OpenMausBot 接上的所有引擎和模型（可搜尋、分 Cloud / API keys / Local、可選 Reasoning effort）。OpenMausBot 的引擎或模型有變動時，選單會自動更新。
- **直接下命令：** 訊息框直接送到 OpenMausBot（官方 CLI 的 `send`，帶 `--send-id` 冪等），回覆再輪詢回來；也可以按 Stop 中斷目前的 turn。不確定有沒有送出的訊息絕不重送。
- **人員同步：**
  - 在 OpenMausBot **新增 Bot** 時，辦公室會跳出「新人入職」卡片。新 Bot 會從入口走進來並分到座位；沒有空間時，辦公室會自動擴建一個「Expansion Wing」。它馬上就能用 Live 聊天，也能被指派任務。
  - **刪除 Bot** 時，要連續兩次檢查都找不到它，才會算是真的離開。之後辦公室會顯示「離開本公司」，它會走出辦公室，座位也會被釋放。連線失敗不會被當成刪除。
- **存成成果、追蹤成任務：** 可以把 OpenMausBot 的真實回覆存到成果看板，或當成任務來追蹤。

### E. 資料來源和回放

- 每個事件都會標示 **REAL（真實）/ SIMULATED（模擬）/ REPLAYED（回放）/ UNKNOWN（未知）**，模擬資料不會跟真實資料搞混。
- **模擬：** 用標示清楚的假活動，讓辦公室保持熱鬧。
- **本機資料夾：** 從你授權的 `.jsonl` 資料夾讀取真實事件，只讀不寫。
- **回放：** 用 0.5 到 4 倍速播放錄下來的過程，可以拖動時間軸，也可以跟隨某個 Bot。

---

## 二、怎麼執行

**需求：** Node.js 24 以上，因為專案用到 Node 內建的 `node:sqlite`。

```sh
npm install                 # 第一次才需要
cp .env.example .env        # 第一次才需要，之後再編輯 .env
npm run dev                 # 開發模式
```

打開 **http://127.0.0.1:5173**。API 跑在 4319 port，Vite 會把 `/api` 的請求轉給它。

其他執行方式：

```sh
npm start                   # 先打包，再用 http://127.0.0.1:4319 提供整個 App
OFFICE_PORT=4329 OFFICE_FRONTEND_PORT=5183 npm run dev   # 換成其他 port
```

### `.env` 主要設定

| 設定 | 作用 |
|---|---|
| `ENABLE_MAUSBOT_LIVE_CONTROL`、`MAUSBOT_CLI_PATH`、`MAUSBOT_PORT` | 開啟 OpenMausBot Live |
| `MAUSBOT_SEND_ENABLED` | 直接下命令（預設開啟） |

### 使用 OpenMausBot Live

1. 安裝並登入 OpenMausBot（桌面 App 或 `npm install -g openmausbot`），啟動它的 harness（`127.0.0.1:8799`）。
2. 在 `.env` 設定 `ENABLE_MAUSBOT_LIVE_CONTROL=true`（`MAUSBOT_CLI_PATH` 預設指向桌面 App 內建的 CLI），然後執行 `npm run dev`。
3. 在 Live 分頁 Resume 開始讀取；訊息框可直接下命令，回覆會回到辦公室。

### 測試

```sh
npm run check      # 型別檢查 + lint + 單元測試 + 打包
npm run test:e2e   # Playwright 瀏覽器測試（第一次要先執行 npx playwright install chromium）
```

### 遠端使用（不支援 Vercel）

本專案不能用 Vercel／serverless 部署：後端是長駐 Fastify、SSE、SQLite 與本機檔案，而且 Live Control 會呼叫本機的 `openmausbot` CLI。要從其他裝置使用，請讓程式跑在裝有 OpenMausBot 的機器上，再用 Cloudflare Tunnel + Access（公開網址＋登入）或 Tailscale Serve（私人 tailnet）轉發 `127.0.0.1:4319`。完整步驟見 [deployment/remote-access.md](deployment/remote-access.md)。

---

## 三、使用的技術

### 整體架構

```
瀏覽器（React + Three.js） ←— SSE 即時更新 —  Fastify 伺服器（Node.js） ——→ OpenMausBot
          │                                              │
          └──── /api REST 請求 ────────────────────────→├── SQLite（事件、設定）
                                                         ├── JSON 檔（成果、OpenMausBot 任務）
                                                         └── openmausbot CLI ──→ OpenMausBot harness
        shared/：前後端和測試共用的純 TypeScript 邏輯
```

專案分成三個部分：`frontend/`（畫面）、`backend/`（本機伺服器）和 `shared/`（前後端共用的邏輯）。

### 程式語言

- **TypeScript 6：** 前端和後端全部都有型別，用 `tsc --noEmit` 檢查。

### 前端（`frontend/src`）

| 技術 | 用途 |
|---|---|
| **React 19** | 建立使用者介面（面板、分頁、表單） |
| **Three.js** | 畫出辦公室的 3D 引擎 |
| **React Three Fiber**（`@react-three/fiber`） | 用 React 元件的方式寫 Three.js 場景 |
| **drei**（`@react-three/drei`） | R3F 的現成工具，例如鏡頭控制 |
| **Zustand** | 輕量的狀態管理（佈局、選取、設定、復原／重做） |
| **Tailwind CSS 4** | 樣式 |
| **Motion** | 介面動畫 |
| **lucide-react** | 圖示 |
| **Vite 8** | 開發伺服器（支援熱更新）和正式版打包 |
| **Web Audio API** | 用程式產生音效，不需要音訊檔 |

**3D 畫面是怎麼做的：**

- **鏡頭：** 正交鏡頭，用真正的等角視角。
- **像素風：** 先用低解析度畫出場景，再用 `image-rendering: pixelated` 放大。
- **模型：** 所有家具和人物都是用程式組出來的體素（小方塊），沒有任何 3D 模型檔。
- **效能：**
  - 每件家具合併成一個網格，樹木用 instancing 重複繪製。
  - 陰影只在場景有變化時才重新計算。
  - 人物動畫在 `useFrame` 裡更新，不會讓 React 每一幀都重新渲染。

### 後端（`backend/src`）

| 技術 | 用途 |
|---|---|
| **Node.js 24** | 執行環境 |
| **Fastify 5** | REST API 的網頁伺服器，只監聽 127.0.0.1 |
| **Server-Sent Events（SSE）** | 把即時事件推送到瀏覽器（`/api/stream`） |
| **SQLite**（Node 內建的 `node:sqlite`） | 儲存事件（用 ID 防止重複）和 App 設定 |
| **Zod 4** | 驗證每個請求和每筆外部資料 |
| **tsx** | 直接執行 TypeScript，不需要先編譯 |

**資料流程：** 事件來源（模擬、本機資料夾或 OpenMausBot）→ 存進 SQLite → 透過 SSE 送到瀏覽器 → 更新狀態 → Bot 的「大腦」（`shared/behavior.ts` 裡的狀態機）決定要做什麼 → 3D 場景畫出來。

### OpenMausBot 整合

- **官方 `openmausbot` CLI：** 伺服器用它讀取 Bot 列表與對話，並直接下命令（`send`／`interrupt`）。一次只發一個呼叫，有逾時和退避機制；`--send-id` 保證同一則訊息不會送兩次。
- **harness**（`127.0.0.1:8799`）：OpenMausBot 的本機伺服器，CLI 透過 `OMB_PORT` 連到它。

### 核心邏輯（`shared/`）

這部分是純 TypeScript，沒有介面，所以很容易測試：

- `pathfinding.ts`：8 方向的 A* 尋路。
- `behavior.ts`：每個 Bot 的行為狀態機（閒置、工作、走路、開會等）。
- `layout.ts`：辦公室格子、佈局驗證和調整大小。
- `staffRoster.ts`、`staffing.ts`：OpenMausBot 人員同步、分配座位和擴建辦公室。
- `events.ts`、`replay.ts`、`progression.ts`：事件、回放，以及經驗值和金幣。

### 品質工具

| 工具 | 用途 |
|---|---|
| **Vitest** | 單元和整合測試（174 個） |
| **Playwright** | 在真實 App 裡模擬點擊的瀏覽器測試 |
| **ESLint**（加上 react-hooks 外掛） | 程式碼品質檢查 |
| **Prettier** | 程式碼排版 |
| **concurrently** | 讓 `npm run dev` 同時啟動 API 伺服器和 Vite |

### 安全設計

- **網路：** 伺服器只監聽 `127.0.0.1`。
- **OpenMausBot Live：** 預設關閉。不確定有沒有送出的訊息絕不重送，所以同一則訊息不會被送兩次。
- **模型輸出：** 模型回傳的內容絕不會直接插入成 HTML。
