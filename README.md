# 郵遞區號・快捷區智慧查詢 MVP

手機優先、繁體中文、離線文字地名／三碼郵遞區號候選搜尋 PWA。郵遞區號取自 103.12.25 舊表；快捷區狀態不會由郵遞區號推測，目前尚未取得並逐條覆核中華郵政 22 個頁面的完整規則原文，故顯示「人工確認」。

## 本機執行

需要 Python 3.10+、`openpyxl` 與 `pypdf`。舊 BIFF `.xls` 由隨附的標準函式庫讀取器解析。Codex 桌面環境可使用其附帶的 Python runtime；一般環境可執行 `python -m pip install openpyxl pypdf`。

```powershell
python scripts/build_data.py
python -m http.server 8000
```

在瀏覽器開啟 `http://localhost:8000`。PWA 離線快取須由 localhost 或 HTTPS 提供；第一次開啟需連線載入靜態檔案和搜尋索引。更新來源後再次執行資料建置並重新整理網站。

## 部署到 GitHub Pages

此專案已附 GitHub Actions 工作流程：將本目錄內容放進一個新的 GitHub 儲存庫，使用 `main` 分支後，每次推送會自動部署。第一次需在該儲存庫的 **Settings → Pages → Build and deployment** 選擇 **GitHub Actions**。完成後網址格式為 `https://<帳號>.github.io/<儲存庫名稱>/`。亦可在 Actions 頁面手動執行部署。

GitHub Free 個人帳號需使用公開儲存庫才能啟用 Pages；公開儲存庫中的程式與處理後資料可供任何人檢視。提供的原始檔放在 `data/raw/`，由 `.gitignore` 排除，不會被 Git 納入；Pages 部署產物也只包含網站、搜尋索引與必要靜態資源。若你的方案支援私有儲存庫 Pages，仍應確認網站的發布可見性設定。

不需後端或付費 AI API。部署前應確認公司資訊安全政策允許使用瀏覽器語音辨識；Web Speech API 可能把音訊送往瀏覽器／作業系統服務。文字搜尋在本機執行，不記錄查詢。也可將網站檔案部署到其他 HTTPS 靜態主機。

## 目前資料覆蓋

| 來源 | 實際盤點 | 可用範圍 |
|---|---|---|
| 道路路名表-總表.xlsx | 工作表 123,400 資料列；其中 121,754 列可讀到道路名及縣市。版本 26.10.1、更新日 2026-10-30 | 道路名稱供語音／文字辨識比對；沒有鄉鎮市區、門牌或郵遞區號。資料未涵蓋 22 縣市清單中的 2 個縣 |
| 全國路名資料 115 CSV | 35,798 原始列；去除 9 筆重複後 35,789 筆，21 縣市、361 鄉鎮市區 | `city` 縣市、`site_id` 縣市加鄉鎮市區、`road` 路名；連江縣缺列，沒有門牌範圍、郵遞區號或快捷區規則。用作路名辨識／行政區提示，不作候選名稱或郵遞區號來源 |
| 村里代碼檔-115年9月（UTF8）.pdf | 142 頁、7,781 筆村里代碼／行政區代碼／名稱；抽取原文另存 | 7,781 筆行政區代碼均能在 RSCD 檔找到相同代碼字串；RSCD 名稱含歷史形式，未當成現行標準名稱 |
| 省市縣市鄉鎮市區代碼（RSCD0103）.txt | Big5 解碼；含臺北縣等舊制名稱 | 歷史代碼名稱搜尋提示，不能當作現行行政區主檔 |
| 103.12.25 郵遞區號前 3 碼 XLS | 3 張工作表，僅第 1 張有資料；368 筆地區／三碼、368 個不同碼、22 縣市，重複與未解析列皆為 0 | 與 RSCD、村里代碼交叉連結 7,781/7,781 筆；此為 103.12.25 版本，現行有效性仍須核對 |
| 中華郵政 22 縣市快捷區頁面 | 已核對 22 個官方 URL 可開啟；僅保留基隆市頁面短摘錄，該頁顯示更新日期 114/06/20 | 0 筆已驗證規則；完整原文尚未封存，不推測 |

完整筆數、來源檔 SHA-256 和覆蓋限制見 `data/parsed/coverage-report.json`。原始來源保存在 `data/raw/`（Git 忽略原始檔）。全國路名已整理在 `data/parsed/road-directory.json`，搜尋索引只保留路名、縣市和行政區；PDF 全文文字抽取結果保存在 `data/parsed/村里代碼檔-115年9月-抽取原文.txt`。`data/parsed/postal-prefixes.json` 保留 XLS 原列名稱及工作表位置；`data/parsed/village-postal-links.json` 記錄村里代碼至郵遞區號的連結依據；`data/parsed/unparsed-official-rules.json` 列出 22 個尚未封存完整原文、未解析的官方頁面。

## 更新與覆核

更新全國路名資料時，把官方 CSV 存為 `data/raw/opendata115road.csv`，執行 `python scripts/update_national_road_data.py`；也可指定其他 CSV 路徑。此步驟只用 Python 標準函式庫，不必重跑 Excel/PDF 解析。完整重建所有來源仍可執行 `python scripts/build_data.py`。更新腳本保留來源雜湊與覆蓋報告。郵遞區號表更新時，應重新核對欄位和交叉關聯；快捷區每條規則需同時保留官方原文、URL、擷取日期、適用行政區、解析狀態和覆核者。未覆核或解析衝突的規則不可發布為快捷／非快捷。

### 鄉鎮市區／村里 API 怎麼用

內政部國土測繪中心提供免費 XML API。先查縣市代碼，再用縣市代碼查鄉鎮市區，最後把回傳的 `towncode01` 帶入村里 API：

1. 縣市清單：`https://api.nlsc.gov.tw/other/ListCounty`
2. 鄉鎮市區：`https://api.nlsc.gov.tw/other/ListTown1/{縣市代碼}`
3. 村里：`https://api.nlsc.gov.tw/other/ListVillage/{縣市代碼}/{towncode01}`

例如文件範例的 `B`、`B01`：`https://api.nlsc.gov.tw/other/ListTown1/B`，從 XML 選取所需鄉鎮市區的 `towncode01`，再開 `https://api.nlsc.gov.tw/other/ListVillage/B/B01` 查看該鄉鎮市區的村里。API 回傳 XML，可直接在瀏覽器開啟檢視，也可由程式以 HTTP GET 讀取。若要更新本機離線索引，需另寫匯入程序並核對回傳欄位及更新日期；API 不會自動把資料寫進網站。官方說明：[鄉鎮市區清單](https://data.gov.tw/dataset/102011)、[村里清單](https://data.gov.tw/dataset/102017)、[縣市清單](https://data.gov.tw/en/datasets/101905)。

目前列出的 22 個官方網址在網站「資料來源與目前限制」中可逐一開啟。只保存一段基隆市頁面的短摘錄供格式檢查；它標記為未解析且不參與判定。完整官方頁面原文尚未封存，0 筆規則經覆核。來源頁面會變動，因此匯入原文時須記錄擷取時間及官方顯示的更新日期；不能以連結存在當成規則已驗證。

## 功能狀態與限制

- 有 4 種狀態樣式：快捷、非快捷、待補充、人工確認；因無已核實規則，目前只會顯示後兩者。
- 候選與輸出名稱只取自 `103.12.25` 郵遞區號表。全國路名、村里和行政區來源只在背景協助辨識；道路比對可提示來源行政區，再依同縣市與區名查郵遞區號表。嘉義市、新竹市若該區沒有獨立三碼而表內只有唯一市級列，沿用表中市級碼；不拆分、不推算。若同名道路有多個區，顯示來源表對應的郵遞區號候選供確認。
- 支援語音按鈕、停止、重來、下一筆、播報開關；瀏覽器不支援 Web Speech 時降級至文字欄與手機鍵盤語音。iPhone Chrome 會提示改用鍵盤聽寫或 Safari，避免顯示未實際收音的狀態。
- 搜尋索引做台／臺正規化與來源表名稱比對，不含注音、拼音或真正同音演算法，也不自動把候選當成正確地址。
- PWA 可快取靜態頁及文字索引。瀏覽器語音辨識不保證離線。
- 不會保存姓名、電話、完整地址、錄音或查詢紀錄；語音供應商的傳輸由瀏覽器／作業系統決定。

## 驗證

```powershell
python -m unittest discover -s tests -v
node --check app.js
node tests/test_app_candidates.cjs
```

測試驗證資料解析完整性與安全發布閘門，不代表未取得的郵遞區號或快捷規則已核對。
