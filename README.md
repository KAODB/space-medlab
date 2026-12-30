# Simulated Space Medical Lab

https://kaodb.github.io/space-medlab/

For teams sending a marketed drug or medical device to space: can it fly, and how long will it keep?

## Use
Pick a formulation or build one (ingredients and concentrations; English names; any drug with a PubChem structure). Choose cabin, refrigerator or outside the space station, and a duration; outside, also surface material and insulation. The report shows what is left, whether temperature, freezing or radiation limits it, and how much rests on measurements, shaded white (measured) to red (inferred). Your browser fetches the station's position and today's space weather from NOAA and CelesTrak.

## How it calculates
Formulas, lookup tables and similar-compound matching; no trained model.
- Position and sunlight: from CelesTrak orbital elements.
- Vial temperature outside: finite elements, radiative exchange only, latent heat released first on freezing. Cabin and refrigerator use measured temperatures.
- Heat loss: first-order Arrhenius. The rate comes from your stability data at two temperatures, or a literature range for that degradation type (only 3 of 10 types so far).
- Radiation loss: dose × water radical yield ÷ drug concentration. Ingredients share radicals by rate constant × concentration. Rate constants: 903 measured values, else a distance-weighted average of the 5 closest compounds on 8 molecular features (leave-one-out median error 1.6×).
- Color: how much better the estimate is than guessing the class average.

## Data
Everything runs in your browser. We have no server and collect nothing. Exception: drug names you type go to PubChem (the US National Institutes of Health compound database) for structure lookup, so don't enter a confidential compound's name.

## Limits
Results are predictions, not measurements. AI wrote the code; nobody has checked the calculations or compared them with spaceflight data. The radiation term gives nearly all water radiolysis products to the active ingredient: an upper bound, so real loss should be smaller.

---

# 模擬太空醫材實驗室

https://kaodb.github.io/space-medlab/

給想把市售藥品或醫材送上太空的團隊：查這罐藥能不能帶、能放多久。

## 怎麼用
挑配方或自己配（成分與濃度；藥名用英文，PubChem（美國國家衛生研究院的化合物資料庫）查得到結構即可）。選艙內、冷藏或艙外與存放時間；艙外可選材質與隔熱。報告列出剩多少、卡在溫度、結冰或輻射，以及幾成有實測根據，顏色從白（實測）到紅（推算）。太空站位置與今日太空天氣由瀏覽器向 NOAA（美國海洋暨大氣總署）與 CelesTrak 抓取。

## 怎麼算
用公式、查表、找相似化合物，沒有訓練模型。
- 位置與日照：用 CelesTrak 軌道根數推算。
- 艙外瓶溫：有限元素法，只靠輻射吸放熱，結冰時先放出熔化熱。艙內、冷藏用實測溫度。
- 熱損失：阿瑞尼斯公式、一階反應。速率由兩個溫度的安定性數據解出，沒填就用同類降解的文獻範圍（十類目前三類有數字）。
- 輻射損失：劑量 × 水的自由基產量 ÷ 藥濃度。自由基按各成分「速率常數 × 濃度」分配。速率常數先查 903 筆實測值；查不到就取 8 項分子特徵最近的 5 個化合物做距離加權平均（留一驗證中位誤差 1.6 倍）。
- 顏色：估計比猜同類平均好多少。

## 資料
全在你的瀏覽器裡計算，我們沒有伺服器、不收集資料。例外：輸入的藥名會送到 PubChem 查結構，保密化合物別輸入名稱。

## 限制
結果是預測，不是量測。程式由 AI（人工智慧）寫，公式計算沒人核對過，也還沒對過太空飛行實測。輻射項把水裂解產物幾乎全算給有效成分，是上限，真實損失應更小。
