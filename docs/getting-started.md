# 開始使用 PrepForge

[產品介紹](README.zh-TW.md) · [文件目錄](README.md) · [開啟 PrepForge](https://prepforge-w0c5.onrender.com)

介面目前使用英文，本指南保留畫面上的名稱，方便對照。
從一份短棋譜開始，完成一輪練習，再檢查一局實戰。

## 1. 建立第一份棋譜

第一次開啟 Library，直接在棋盤上走你的開局；右側會依目前局面列出開局名稱和接下來的走法，點一列就會走出來。按 Start 就練第一手，不必先註冊；練完按 Add moves 可以繼續加長這份棋譜。
想從空白開始時，選 Your own moves 再按 Start；之後新增棋譜用 New repertoire。
沒有帳號時，資料會保留到最後一次使用後 30 天。隨時可以按 Sign up 建立帳號，原本的內容都會留下；登入既有帳號則會合併進去。只有 Teams 和指定分享對象需要帳號。
已有棋譜時也可以用 Import PGN 匯入。Lichess study 的所有章節會合併成同一份棋譜。

開啟棋譜，在棋盤上下幾手你想準備的開局。例如準備黑棋的 Caro-Kann，
可以先輸入 `1. e4 c6 2. d4 d5 3. e5 Bf5`。
回到較早局面，再下一個不同的走法，就會建立分支。
在分支點用浮動卡片選擇走法，也可以用 ↑／↓ 選擇、→ 前進。
卡片右側的 × 可以收起選項，↑／↓ 會重新開啟。

右側走法樹可以切換局面；Explorer 的 Masters／Players 提供對局統計。
需要延伸時，從棋譜的 More → Explore 選 Generate moves。先在棋盤輸入要保留的路線或匯入 PGN，再選這條路線上的任一局面：Generate 會從這條主線的最後一步接著往下長。用滑桿設定接下來兩回合的目標覆蓋率（5% 到 100%，預設 70%）。結束時會顯示實際達到的比例。系統依對手走法出現的機率、Stockfish 首選和分支離目前局面的距離安排先後，並沿既有路線繼續補棋。對手棋力與引擎搜尋深度沿用 Settings。
Coverage 的 Whole repertoire 會掃描整份棋譜，包含旁支。選 Current branch 時，掃描、預覽與儲存都限於選定節點和它的子分支。即使其他路線走到相同局面，也不會借用那邊的走法。
勾選缺口後按 Preview 查看建議棋路。按 Add 儲存，或選 Add & practice 儲存後只練勾選的回應。
等待 Saved 後返回 Library，再開啟一次，確認內容已儲存。
刪除走法時，該步與後續分支會立即從畫面移除；底部的 Undo 可立即還原。
點標題顏色旁的路線圖（或 More → Explore → Atlas），選擇 Whole repertoire 或 Current position，查看路線圖、Preparation index 與 Replies、Reach、Depth、Consistency、Ease 五項雷達圖；切換範圍會立即更新。Consistency、Ease 沒有可比較局面時顯示破折號。個人訓練熟悉度另列為 Imprint；未訓練時顯示破折號。
若只想練目前分支，在 Atlas 選 Current position → Train，或從棋步選單選 Train this branch。
註解或改名儲存失敗時，可在原對話框重試。

![棋盤、分支與 Explorer](assets/repertoire-desktop.png)

## 2. 完成一輪訓練

Library 棋譜列的 weak、due、new 是各類走法的總數。按 Train 會開始或接續這份棋譜的智慧訓練，排程決定本輪練哪些招。
開啟 Train，先在 Due queue 選擇要練的棋譜範圍，再按 Start。
程式會走對手的棋，輪到自己時，在棋盤上下出準備過的回應。
想不起來可以使用提示；完成後查看本輪結果。
每輪預設選 12 個訓練目標，待複習的走法多時會增加到最多 30 個。新招優先挑選實戰較常遇到的棋路。同一輪混合訓練中，相同局面的同一招只排一次。
即使手順或棋譜不同，同一局面的同一招都會共用你的複習紀錄和下次到期時間。
待練走法會依棋譜順序排列，相鄰路線保留共用的開局，不必反覆從頭播放。
進度按本輪自己的走法計算。示範、回想和錯題重試只計一次。作答在本機處理，儲存不會阻擋下一手。

其他訓練方式：

| 模式 | 操作 |
| --- | --- |
| Rehearse | 選一份棋譜，按 Start，依棋譜順序練完所有自己的走法；沒練過的走法先示範再回想，中斷後按 Resume 接續 |
| Practice | 選 Maia、Lichess Explorer 或自己的棋譜作為對手來源，再按 Play |
| Blitz | 在 Due queue 開始前打開開關，每手限時 10 秒 |

Random position 只採用 Stockfish 評估在 −1.5～+1.5 內且無將殺的局面；找不到合適局面時可重試。
Practice 結束後按 Analyze game，會載入棋譜並自動開始整局分析。
Lichess Explorer 資料不足時由 Maia 接手，後續不再逐步查詢資料庫；悔棋後會重新判斷。
手機與桌面都可用 Drill／Practice 分頁切換。對手思考時可拖曳自己的棋子預走（premove），
對手落子後會重新檢查合法性；不合法的預走會取消。點空格可取消預走並清除自畫箭頭與圈選。
兵到達底線時，選擇后、車、象或馬完成升變；按 Escape 或點選單外可取消。
History 記錄此帳號在目前瀏覽器完成的訓練；
這份歷史紀錄不跨裝置同步，清除網站儲存空間會一併刪除。

![訓練首頁](assets/train-desktop.png)

![訓練中的走法進度](assets/train-session.png)

## 3. 對照一局實戰

在 Settings 連結 Lichess 帳號，再到 Games 新增自己的對局來源。
重新開啟 Games 時，會用目前的棋譜和練習紀錄重新比對快取的對局，不會重複評分。有新局或沒有快取時會自動抓取。手動按 Check 可抓取所有所選來源合計最近的指定局數。
已連結帳號在實戰中走對的準備招，若對局結束時間晚於上次複習，就會在該時間記一筆 Good。偏離準備的走法會排入練習。
開啟一局查看 Preparation detail，用棋盤時間軸切換步數。
選 Hotspots 可依來源帳號查看跨局重複出現的準備漏洞，再點開其中一局。
Games、Analyze 與混合訓練都會使用已啟用的自有棋譜，以及直接或透過團隊分享給你的棋譜。公開連結不計入。共享棋譜的練習只影響自己的進度。轉位回到已準備的局面後，比對會繼續，跳過的走法不會得到 Good。
若顯示 No repertoire，在棋盤時間軸選到要準備的局面，再按 Create repertoire。確認名稱和執子方後，會帶入選定局面之前的走法，並在棋譜中開啟該局面。

| 結果 | 下一步 |
| --- | --- |
| Line ended | 已走完準備，選 Extend line 從最後的局面繼續編輯 |
| You left prep | 查看原本的回應，用 Train 複習忘記的走法 |
| Opponent left prep | 自有棋譜按 Add reply 會在 Build 下入對手那一手，接著可補自己的回應。共享棋譜按 Open in Build 只定位 |
| No repertoire | 選擇局面後用 Create repertoire 建立棋譜 |

訪客也可以在 Analyze 分析整局。同一分頁重新整理後可恢復當前棋局的 PGN 與位置，但批次選單與報告會消失。重新整理或關閉分頁前，請自行保存需要的 PGN。
登入後會匯入棋局並儲存分析。若存檔失敗，按 Retry save 即可重送，不必重跑引擎。

從 Games 或 Scout 按 Analyze 就會開啟已儲存的分析，或自動開始新分析。看到對手新招時，在 Analyze 的 Coach 按 Open in Build 會開啟偏離前的局面，由你決定要加入的走法。
也可以在 Analyze 貼上 PGN，或用輸入框旁的 File 開啟 PGN 檔案，
棋局一開啟就會分析。一次最多 20 盤，選單會標出無效棋局。第一盤有效棋局留在畫面上，其餘有效棋局會依序分析，無須逐盤點選。請保持分頁開啟直到完成。分析完成後，
查看走法分類、評估曲線與轉折點。候選變化會加入走法表；點選原局走法即可
回到原局，使用棋盤下的箭頭或鍵盤 ←／→ 逐手瀏覽。
展開 Game Report 查看雙方準確率與階段數據；失誤依棋步先後排列在白黑雙方兩條橫列，
以 ?!、?、?? 標示類型，操作時顯示損失百分比。
滑鼠移過圖表可預覽局面，移開還原，點選才切換到該步；手機直接點選。
切換相近的關鍵步或進入 Retry 局面時，棋盤會以 Train 的節奏播放中間的走法。
Retry 從目前位置之後的下一個錯誤或偏離準備處開始，藏住答案、接受同色棋譜中該局面的任一啟用走法，並自動進入下一題。
Coach 的招法與 Engine 的變化也可用滑鼠連續預覽，手機輕點 Coach 招法可預覽，再點一次還原。
展開 Move grades 查看完整分類統計。
Past analyses 中，已識別執子方的對局用 +／−／= 表示勝／負／和。
要儲存走到開局準備偏離處的路線，在 Game Report 的偏離列選 **+ Repertoire**，再選目標棋譜。

## 4. 補上一個缺口

回到棋譜的 Coverage，選掃描範圍與 Horizon，再按 Scan。
每個己方局面會把權重分給所有啟用且已準備的走法，主線是每條旁支的兩倍。
這是掃描用的假設，未採用你的歷史選招頻率。缺口依到達局面的權重乘上對手選招機率排序，
同分時優先列出已收錄但缺少回應的走法，再優先列出較淺的局面。
從缺口清單挑一個局面，預覽回應；確認內容後才加入棋譜。
掃描過一次後，棋譜或掃描選項一有變動，缺口清單會自動更新，不必再按 Scan。
等待 Saved，再回 Train 練習新增的準備。

## 針對對手與分享

Scout 可以新增對手的 Lichess 來源，依顏色與棋速查看常走路線。
With White／With Black 指對手的執子方；加入準備時，選相反顏色的棋譜。
對局覆蓋率只統計前四回合，較短的對局算到結束。單列 In your prep 會檢查整條路線和建議回應。Add all gaps 只加入仍有缺口的路線。
點開局條的第一步可篩選路線，按 All 還原。用右側棋盤檢查選中的路線，再用 Add to prep 選目標棋譜。

共享棋譜中，從 More → Collaborate 開啟 Activity，查看修改者、時間與受影響的棋步；未讀修改的棋步旁會有小點。
按棋步跳到局面，確認後用 Mark read 清除標記。擁有者可按 Restore edit 還原近期樹狀編輯；
遇到同一內容後來又被修改、或新增後續走法時，需先處理較新的操作。還原不包含訓練紀錄。

選棋步後，從 More → Collaborate → Discuss position 就目前局面留言、回覆或 Resolve；所有能讀取該棋譜的登入成員都能參與。
轉位會共用同一局面討論。原分支刪除後，討論仍列在 Detached position；編輯者可選替代局面，
從討論列表打開原串，再按 Attach here 重新掛上。公開分享連結不提供討論入口。

![局面討論與回覆](assets/repertoire-discussion.png)

擁有者可從 More → Manage 改名、啟用、停用或刪除棋譜。擁有者及獲得 Can copy 或 Can edit 權限的登入成員可用 Export PGN 或 Export backup。唯讀成員與公開連結沒有匯出選項。
Library 的棋譜選單也提供分享入口，Teams 管理團隊與共享棋譜。
對個人與團隊可設定 View only、Can copy 或 Can edit。
公開連結只提供瀏覽或複製；有複製權限時，接收者可選 Copy to my account，
再編輯自己的副本。

## 手機操作與引擎準備

手機棋盤頁用 Views 開啟全域導覽；Scout、Teams、Settings 位於 More。
棋譜的走法樹與 Explorer／Coverage 以頁籤切換。

<img src="assets/repertoire-mobile.png" alt="手機版棋譜工作區" width="300">

首次使用 Stockfish 或 Maia3 時，依畫面下載引擎資源。
若顯示引擎無法使用，先到 Settings 檢查下載與引擎狀態，再依錯誤提示處理。
自行架設時，請核對[模型網址與跨來源隔離設定](DEPLOYMENT.md)。

本指南的入口名稱已對照目前原始碼與桌面／手機測試畫面。
