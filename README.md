# 分帳ㄛ

出遊、聚餐一起記帳，即時同步，自動算出轉帳次數最少的結算方式。
朋友點連結、選名字就能用，不用登入。

## 上線步驟

### 1. 建立 Firebase 專案（存放帳本）
1. 到 <https://console.firebase.google.com> 新增專案，Google Analytics 可以關掉。
2. 左側選單找到 **Firestore Database**，建立資料庫，位置選 `asia-east1`（台灣），以**正式版模式**啟動。
3. 開啟 Firestore 的「規則」分頁，把 `firestore.rules` 的內容整份貼上取代，按「發布」。
4. 到「專案設定」→「一般」→「你的應用程式」，新增一個**網頁**應用程式，不用勾選 Hosting。
5. 把畫面上的 `firebaseConfig` 內容填進 `firebase-config.js`。

### 2. 開啟 GitHub Pages
1. 免費方案的 GitHub Pages 需要**公開**的儲存庫。
2. 到儲存庫的 Settings → Pages，Source 選「Deploy from a branch」，分支選 `main`、資料夾選 `/ (root)`。
3. 等一兩分鐘，網址會是 `https://<帳號>.github.io/<儲存庫名稱>/`。

## 使用前要知道

- 拿到帳本連結的人都能查看和編輯，請只貼給一起分帳的人。
- 網站首頁任何人都打得開，也能建立自己的帳本，會共用你的 Firebase 免費額度。
- `firebase-config.js` 的設定值本來就會公開，不是密碼；資料由 `firestore.rules` 保護。
- 匯率每台裝置每天抓一次，記帳當下鎖定。抓不到時可以手動輸入。
- 14 人以內保證轉帳次數最少，超過則用近似算法。

## 管理頁（`admin.html`）

- **擁有者**可以看到所有帳本、丟進垃圾桶、復原、永久刪除，並授權別人。
- **被授權的人**只能把自己有連結的帳本丟進垃圾桶。

第一次設定：
1. Firebase 主控台 → Authentication → 登入方式，啟用 Google。
2. Authentication → 設定 → 已授權網域，加入 `<帳號>.github.io`。
3. 發布最新的 `firestore.rules`。
4. Firestore 資料頁新增集合 `admins`，文件 ID 填擁有者的 Google 信箱（全部小寫），欄位 `role`（string）填 `owner`。

擁有者只能用第 4 步的方式建立。請不要把信箱寫進這個公開的儲存庫。

## 更新安全規則

改到 `firestore.rules` 時，要先到 Firebase 主控台重新發布規則，再把程式推上 `main`，否則新欄位會存不進去。

## 開發

```bash
npm test
```

## 改完程式後

修改任何 `.js` 或 `.css` 後，先執行 `npm run stamp` 更新網頁裡的版本號，再執行 `npm test`。少了這一步，瀏覽器可能混用新舊檔案而打不開。
