# PrepForge Chess

建立開局棋譜、練熟準備過的走法，再用實戰找出下一個要補的缺口。

[開啟 PrepForge](https://prepforge-w0c5.onrender.com) · [開始使用](getting-started.md) · [文件目錄](README.md) · [English](../README.md)

[![CI](https://github.com/unloke/prepforge/actions/workflows/ci.yml/badge.svg)](https://github.com/unloke/prepforge/actions/workflows/ci.yml)
[![授權：AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](../LICENSE)

![棋譜工作區：活動、局面討論與路線圖紋](assets/repertoire-desktop.png)

PrepForge 把開局準備、間隔複習與賽後檢查放在同一個網頁應用。
把要下的路線存進棋譜，練習自己的回應，再對照 Lichess 實戰，檢查忘記的走法與尚未準備的局面。

Stockfish 在你的裝置上評估局面；Maia3 依指定棋力預測人類的走法。
兩者都在瀏覽器執行。

## 可以做什麼

### 建立與補齊棋譜

直接在棋盤走棋，或匯入 PGN。系統會合併 study 中能接入同一棵棋樹的章節，並列出未合併的章節。整理主線與分支，加入註解、箭頭和標記。
在 Explorer 查看 Masters、Players 的對局資料與引擎候選，從目前局面沿既有準備延伸。在 Generate moves 拖動主幹，指定主線要延伸到第幾回合。Replies answered 設定每個局面要準備的對手應手比例，設為 0 就只延伸主線。越常見的應手，旁支延伸得越深。按 Stop 會保留已完成的部分。對手棋力與引擎搜尋深度沿用 Settings。
在 Coverage 勾選缺口後按 Preview，可在各列查看建議棋路。保留想加的項目，按 Add 儲存，或選 Add & practice 儲存後只練選取的回應。
Whole repertoire 掃描主線和其他已準備的分支，Current branch 只掃描目前分支。缺口依預估影響排序。
分支選擇浮在走法樹上方；刪除走法會立即更新畫面，底部的小型 Undo 可立即還原整個分支。
點標題顏色旁的路線圖即可開啟 Atlas，選擇整份棋譜或目前局面，查看分支路線圖、Preparation index，以及 Replies、Reach、Depth、Consistency、Ease 五項雷達圖。指數依開局結束判定計算已儲存路線的準備程度；個人訓練紀錄另列為 Imprint。
可從 Atlas 或棋步選單的 **Train this branch** 啟動分支練習。

![開局圖譜：實際棋譜的分支路線](assets/repertoire-atlas.png)

### 練熟自己的回應

FSRS 依作答紀錄安排複習。Due queue 集中待練走法，Rehearse 用同一套佇列把一份棋譜的所有走法走一遍，中斷後可接續，
Practice 則能與 Maia、Lichess Explorer 或自己的棋譜對弈。
進度按走法計算。接續訓練時會保留錯題和重試階段。混合錯題練習與一般 Due queue 分開儲存。
每輪預設選 12 個訓練目標，待複習的走法多時會增加到最多 30 個。新招優先挑選實戰較常遇到的棋路。同一輪混合訓練中，相同局面的同一招只排一次。
即使手順或棋譜不同，同一局面的同一招都會共用你的複習紀錄和下次到期時間。
Due queue 依棋譜順序連續練習，相鄰路線保留共用的開局；作答後立即推進，進度在背景儲存。
Random 局面須經 Stockfish 確認評估介於 −1.5～+1.5，並排除將殺局面。
Practice 在轉位回到已準備的局面時會重新採用棋譜。局面第三次出現或符合五十回合規則時自動記和。
Practice 支援選擇升變棋種，也能在對手思考時預走（premove）；點棋盤空格可取消預走並清除自畫記號。
離開 Lichess 資料庫後由 Maia 接手，不再逐步等待網路查詢；結束後按 Analyze game 會自動開始整局分析。

### 檢查實戰偏離

Games 對照 Lichess 對局與你的棋譜，區分忘記準備、對手新招，以及尚未覆蓋的局面。重新開啟時，快取的對局會依目前棋譜重新比對。選用外部帳號或上次只取得部分來源時會重新抓取。Hotspots 會計入未完局的偏離次數，勝和負與得分只採用已知結果。
已連結帳號在實戰中走對的準備招，若對局結束時間晚於上次複習，就會在該時間記一筆 Good。偏離準備的走法會排入練習。
用棋盤時間軸跳到偏離處，或把整局帶進 Analyze。Hotspots 依來源帳號分組，跨局彙整重複忘記的準備招，以及對手重複走出的偏離招。
Games、Analyze 與混合訓練使用已啟用的自有棋譜，以及直接或透過團隊分享給你的棋譜。公開連結不計入。不同手順回到同一局面後會接續比對，訓練紀錄各自獨立。
沒有符合的棋譜時，可從選定的實戰局面建立新棋譜。

### 分析關鍵局面

貼上 PGN、開啟 .pgn 檔，或從 Games、Scout、練習對局選 Analyze，就會載入已存的分析或開始分析。一次可貼上最多 20 盤棋。第一盤有效棋局會留在畫面上，其他有效棋局依序分析。選單會顯示每盤結果與無法解析的棋局。請保持分頁開啟直到完成。
分析完成後可查看走法分類、評估曲線與轉折點。連線時，訪客和已註冊使用者的 PGN 與瀏覽器計算的走法分級都會儲存到伺服器。無法建立工作階段時仍可在瀏覽器分析。有 Lichess 局號時依局號辨識對局，其餘棋局依起始局面、標頭和含註解與變化的棋步辨識。
切換相近的關鍵步或進入 Retry 局面時，棋盤會以 Train 的節奏播放中間的走法。
Retry 從目前位置之後的下一個錯誤或偏離準備處開始，藏住答案、接受棋譜中的任一準備走法，並自動進入下一題。
Game Report 收合時顯示單行摘要，展開後呈現雙方準確率與階段數據。
失誤依棋步先後排列在白黑雙方兩條橫列，以 ?!、?、?? 標示類型。
滑鼠移過可預覽局面與損失，移開還原，點選才切換步數；手機直接點選。
Coach 招法與 Engine 變化支援連續預覽，方便比較相鄰局面。
在 Game Report 的開局準備偏離列按 **+ Repertoire**，可將走到偏離處的路線存入棋譜。

### 針對對手準備

Scout 讀取對手的 Lichess 對局，依執子顏色與棋速篩選，找出值得檢查的開局路線。建議列會分開標示歷史對局比例和假設你採用指定走法時的模型估計。
點開局條的第一步篩選路線，再用右側棋盤步進，或把選中的路線轉入分析、加入棋譜。
Deep scan 會用引擎尋找對局中的失誤與反駁。

### 分享棋譜

對個人或團隊設定 View only、Can copy、Can edit 權限。
公開連結可設為僅瀏覽或允許複製；個人的訓練進度歸屬於該玩家。
More → Collaborate 集中 Activity、Discuss position 與 Share。
Activity 顯示修改者、近期操作與未讀棋步；擁有者可在不衝突於後續編輯時還原某筆樹狀操作。
局面討論會跟隨轉位，原分支刪除後仍保留，也能標記解決或重新掛到其他局面。
註解與改名儲存失敗時，對話框保留輸入，供原處重試。

![錨定在棋譜局面上的討論](assets/repertoire-discussion.png)

<details>
<summary>訓練與手機畫面</summary>

![訓練首頁：待練佇列、路線演練與練習對局](assets/train-desktop.png)

![連續訓練與目前路線的走法進度](assets/train-session.png)

<img src="assets/repertoire-mobile.png" alt="手機寬度下的棋譜工作區" width="300">

</details>

以上是目前版本搭配示範資料的實際畫面；[擷取方式](assets/README.md)另有記錄。

## 在本機啟動

準備 Python 3.11、Node.js 22 與 [uv](https://docs.astral.sh/uv/)，在專案根目錄執行：

```sh
uv sync --python 3.11 --extra server --extra dev
npm ci
npm run build
uv run alembic upgrade head
uv run uvicorn prepforge_chess.api.main:app --reload
```

開啟 [localhost:8000](http://127.0.0.1:8000)。本機預設使用 SQLite，
遷移指令會建立資料表。修改 `web-src/` 後需重新建置。

Maia3 模型權重需要另外設定。依 [.env.example](../.env.example) 與
[模型設定](DEPLOYMENT.md#hugging-face-asset-pin-required-in-production)
指定 `PREPFORGE_MAIA3_ASSET_BASE`。首次使用引擎會下載所需資源，
裝置記憶體與瀏覽器支援會影響可用設定；應用伺服器會提供引擎需要的跨來源隔離標頭。

## 執行架構

| 元件 | 執行位置 | 用途 |
| --- | --- | --- |
| JavaScript SPA／Vite | 瀏覽器 | 棋盤、棋譜編輯與各工作區 |
| Stockfish／WASM | 瀏覽器 | 局面評估與候選路線 |
| Maia3／ONNX | 瀏覽器 | 人類走法預測與練習對手 |
| FastAPI | 伺服器 | 帳號、驗證與儲存瀏覽器提交的分級、分享與同步 |
| PostgreSQL／SQLite | 伺服器 | 棋譜、對局、分析與訓練進度 |

引擎搜尋與模型推論在裝置端執行；帳號與儲存的內容使用 API 和資料庫。
對局與 Explorer 資料來自 Lichess，模型權重另外下載。

## 文件與參與

- [開始使用](getting-started.md)：建立第一份棋譜、練習與檢查對局。
- [開發指南](development.md)：環境、檢查指令、程式目錄與儲存設計。
- [部署指南](DEPLOYMENT.md)：Docker、正式環境設定、模型與維運。
- [技術文件](README.md#implementation)：引擎、Scout 排序、儲存與訓練歸屬。

回報問題或提出功能需求，請[開啟 Issue](https://github.com/unloke/prepforge/issues)，
附上所在工作區、重現步驟、預期結果與瀏覽器；附件請移除私人對局或帳號資訊。
提交程式修改前，執行[相關範圍的檢查](development.md#validation)。

## 授權與致謝

PrepForge Chess 採用 [AGPL-3.0-or-later](../LICENSE)。
使用了 [Stockfish](https://github.com/official-stockfish/Stockfish)、
[Maia](https://www.maiachess.com/)、[Lichess](https://lichess.org/)、
[chess.js](https://github.com/jhlywa/chess.js)、
[cozy-chess](https://github.com/analog-hors/cozy-chess) 與
[FSRS](https://github.com/open-spaced-repetition/py-fsrs)。
改寫的程式碼與隨附套件的授權見[第三方聲明](../THIRD_PARTY_NOTICES.md)。
