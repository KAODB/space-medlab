# Simulated Space Medical Lab

https://kaodb.github.io/space-medlab/

For teams sending a marketed drug or medical device to space: can it fly, and how long will it keep?

## Use
Pick a formulation or build one (ingredients and concentrations; English names; any drug with a PubChem structure). Choose cabin, refrigerator or outside the space station, and a duration; outside, also surface material and insulation. The report shows what is left, whether temperature, freezing or radiation limits it, and how much rests on measurements, shaded white (measured) to red (inferred). Your browser fetches the station's position and today's space weather from NOAA and CelesTrak.

Walk the station interior (12 modules, mouse to look, WASD to move, now through the hatches) and click any of the 83 rack and freezer positions: each card shows cold-storage litres left, crew hours and their cost, peak watts and whether that bay can supply them, where the heat goes, how long the data takes to downlink, the public-document safety gates the sample set must pass, and whether it physically fits. Set an uplink mode and the ground wait, late load, launch and stowage are added before the orbit clock starts; set a return mode and the ride home is added after. Two downloads: one row per study, or one row per day.

## How it calculates
Formulas, lookup tables and similar-compound matching; no trained model.
- Position and sunlight: from CelesTrak orbital elements.
- Vial temperature outside: finite elements, radiative exchange only, latent heat released first on freezing. Cabin and refrigerator use measured temperatures.
- Heat loss: first-order Arrhenius. The rate comes from your stability table (fitted in one pass), two temperature points, or a single half-life at 25 °C with a class-borrowed activation energy; with no data at all, a literature range for that degradation type (only 3 of 10 types so far). An imported table also gets an ICH Q1E shelf-life readout and an isoconversional check.
- Radiation loss: dose × water radical yield ÷ drug concentration. Ingredients share radicals by rate constant × concentration. Rate constants: 903 measured values, else a distance-weighted average of the 5 closest compounds on 8 molecular features (leave-one-out median error 1.6×).
- Color: how much better the estimate is than guessing the class average.
- Interval and verdict: a result computed from the drug's own stability data (two temperature points, a stability table, or the built-in original-product data) comes with an interval that includes model error; none is given from a half-life alone, from class literature, or if the vial freezes. The error comes from testing the engine against published long-term ground stability measurements: 42 drug data series, 170 rows, mostly from Du 2011. Each run feeds the engine only the early data of one series (for example, up to day 353) and predicts the later measured points. If the point estimate clears the limit but any of the following holds, the verdict is "cannot yet say it passes", not a pass: the lower end of the interval is below the limit; the temperature-axis rate is borrowed from class literature and that class has fewer than 3 entries; an endpoint other than content reaches its specification first.
- Endpoints other than content: single degradation products (compared with the ICH Q3B(R2) thresholds if you give a maximum daily dose), total degradation products, protein aggregates and particles. The report says which reaches its specification first, and on which day.

## Machine interface
The same engine runs from the command line, for scripts and AI agents: clone this repo and pipe JSON to `node dev/cli.mjs` (Node 20+, no install, no network).

    echo '{"plan":{"where":"cabin","days":180}}' | node dev/cli.mjs

Input and output shapes are documented at the top of [dev/cli.mjs](dev/cli.mjs). A custom formulation goes in a `mix` field; validation errors come back as JSON on stdout with exit code 1, so one stream is all a machine needs to read. An unknown or misspelt field is an error too, with the correct spelling suggested, never a silent default.

Besides the simulation result, the output carries `verdict`, `interval` (including model error), `endpoints` (which one reaches its specification first, and for each row the value, specification, day and basis), `evidence` (how much of the result rests on measurements) and `engine` (build and date of this version). `specs` is optional: `maxDailyDoseMg` (maximum daily dose in mg; single degradation products are compared with the thresholds in ICH Q3B(R2) Attachment 1) and `totalDegradantPct` (specification for total degradation products, %). An invalid value is also an error, with exit code 1. `brief: true` drops the point-by-point time series; `briefDropped` lists the fields removed. The final numbers do not change.

    echo '{"brief":true,"specs":{"maxDailyDoseMg":4000},"mix":{"name":"t","limitPct":95,"container":"vial","active":{"name":"acetaminophen","mw":151.16,"mgPerMl":10}},"plan":{"days":180}}' | node dev/cli.mjs

## Data
Everything runs in your browser. We have no server and collect nothing. Exception: drug names you type go to PubChem (the US National Institutes of Health compound database) for structure lookup, so don't enter a confidential compound's name.

## Limits
Results are predictions, not measurements. AI wrote the code; nobody has checked the calculations or compared them with spaceflight data. The radiation term gives nearly all water radiolysis products to the active ingredient: an upper bound, so real loss should be smaller. The station interior is the post-2020 configuration and the rack list is updated position by position from 2014 onward; the Russian segment has no interior to enter; one node's interior sits 1.16 m forward of the exterior model.

---

# 模擬太空醫材實驗室

https://kaodb.github.io/space-medlab/

給想把市售藥品或醫材送上太空的團隊：查這罐藥能不能帶、能放多久。

## 怎麼用
挑配方或自己配（成分與濃度；藥名用英文，PubChem（美國國家衛生研究院的化合物資料庫）查得到結構即可）。選艙內、冷藏或艙外與存放時間；艙外可選材質與隔熱。報告列出剩多少、卡在溫度、結冰或輻射，以及幾成有實測根據，顏色從白（實測）到紅（推算）。太空站位置與今日太空天氣由瀏覽器向 NOAA（美國海洋暨大氣總署）與 CelesTrak 抓取。

可以在艙內走動（12 個艙段，滑鼠看、WASD 走，現在走得過艙口），點 83 個機架與冷凍櫃位置：卡片列出冷存還剩幾公升、要花太空人幾小時與多少錢、尖峰幾瓦與這一格供不供得起、熱往哪裡排、資料要傳多久、樣品組要過的公開文件安全關卡，以及放不放得進去。選「怎麼送上去」會把地面等待、臨射前裝載、發射到對接、搬進艙內接上電算在在軌之前；選「怎麼運回來」則算在之後。下載有兩種：一列一個實驗，或一列一天。

## 怎麼算
用公式、查表、找相似化合物，沒有訓練模型。
- 位置與日照：用 CelesTrak 軌道根數推算。
- 艙外瓶溫：有限元素法，只靠輻射吸放熱，結冰時先放出熔化熱。艙內、冷藏用實測溫度。
- 熱損失：阿瑞尼斯公式、一階反應。速率可以來自整張安定性試驗表（一次擬合）、兩個溫度點、或單一個 25 °C 半衰期（活化能借同類文獻）；都沒有才退到同類降解的文獻範圍（十類目前三類有數字）。匯入的表另外給 ICH（國際醫藥法規協和會）Q1E 貨架期與等轉化率診斷。
- 輻射損失：劑量 × 水的自由基產量 ÷ 藥濃度。自由基按各成分「速率常數 × 濃度」分配。速率常數先查 903 筆實測值；查不到就取 8 項分子特徵最近的 5 個化合物做距離加權平均（留一驗證中位誤差 1.6 倍）。
- 顏色：估計比猜同類平均好多少。
- 區間與判定：用藥自己的安定性數據（兩個溫度點、安定性試驗表、原廠範例資料）算的結果，附一個含模型誤差的區間；只有半衰期、借同類文獻或瓶子結冰時不給。誤差是拿公開的地面長期安定性實測回頭驗引擎得到的：42 組藥物數據、170 列，多數出自 Du 2011。每次只餵引擎一組數據的前段（例如第 353 天以前），預測之後的實測點。點估計過了下限、但有下面任何一種情形，判定寫「還不能說會過關」，不寫過關：區間下緣在下限以下；溫度那一軸的速率是借同類文獻、而且那一類不到 3 筆；含量以外的某個終點先碰到規格。
- 含量以外的終點：單一降解產物（填了每日最大劑量就照 ICH Q3B(R2) 的門檻比）與降解產物總量、蛋白質的聚集體、微粒。會寫出哪一個最先碰到規格、第幾天。

## 給機器的入口
同一顆引擎也能從命令列跑，給腳本與 AI（人工智慧）代理接：把這個 repo（程式庫）抓下來，用管線把 JSON（一種資料交換格式）餵給 `node dev/cli.mjs`（Node 20 以上，不用安裝任何東西、不連網）。

    echo '{"plan":{"where":"cabin","days":180}}' | node dev/cli.mjs

輸入與輸出的形狀寫在 [dev/cli.mjs](dev/cli.mjs) 檔頭。自己的配方放在 `mix` 欄位；配方沒過驗證時，錯誤同樣以 JSON 走 stdout（標準輸出）、離開碼 1——機器只要讀一條串流。不認得或拼錯的欄位也當成錯誤、附上正確拼法，不會默默用預設值。

輸出除了模擬結果，還有 `verdict`（判定）、`interval`（含模型誤差的區間）、`endpoints`（哪一個終點最先碰到規格，以及每一列的值、規格、第幾天、根據）、`evidence`（這個結果有幾成建立在實測上）、`engine`（這一版的建置編號與日期）。`specs` 可填可不填：`maxDailyDoseMg`（每日最大劑量，毫克；單一降解產物照 ICH Q3B(R2) 附件一的門檻比）、`totalDegradantPct`（降解產物總量規格，%）。值不合法一樣報錯、離開碼 1。`brief: true` 拿掉逐點的時間序列，`briefDropped` 寫明拿掉了哪些欄位，最終數字不變。

    echo '{"brief":true,"specs":{"maxDailyDoseMg":4000},"mix":{"name":"t","limitPct":95,"container":"vial","active":{"name":"acetaminophen","mw":151.16,"mgPerMl":10}},"plan":{"days":180}}' | node dev/cli.mjs

## 資料
全在你的瀏覽器裡計算，我們沒有伺服器、不收集資料。例外：輸入的藥名會送到 PubChem 查結構，保密化合物別輸入名稱。

## 限制
結果是預測，不是量測。程式由 AI 寫，公式計算沒人核對過，也還沒對過太空飛行實測。輻射項把水裂解產物幾乎全算給有效成分，是上限，真實損失應更小。艙內模型是 2020 年後的配置，機架清單從 2014 年起逐格更新；俄羅斯段沒有可以進去的艙內；節點一的艙內比艙外模型前移 1.16 公尺。
