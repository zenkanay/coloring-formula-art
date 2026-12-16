# AI エージェント引き継ぎドキュメント（HANDOFF）

このドキュメントは、リポジトリ **「1本数式 塗り絵関数ジェネレーター（`coloring-formula-art`）」** の開発を引き継ぐ次の AI エージェント向けの技術・運用サマリーです。数式生成アルゴリズムの詳細は [MECHANISM.md](./MECHANISM.md) を併せて参照してください。

---

## 1. プロジェクト概要

- **目的**: 白黒画像（ドラッグ＆ドロップ / ファイル選択 / `Ctrl+V` 貼り付け）またはブラウザ上の黒ブラシ・消しゴム手描きイラストを解析し、Desmos・Markdown・標準テキスト・Python (NumPy) に貼り付け可能な**1 本の連続な陽関数** $y = f(x)$ （または軽量な補助式分割形式）へ変換するアプリ。
- **実行形態**: **Electron デスクトップアプリ** と **100% クライアント完結の静的 Web アプリ（GitHub Pages）** の両方で `src/` の同一コードベースを共有。
- **公開先**:
  - GitHub リポジトリ: `https://github.com/zenkanay/coloring-formula-art`
  - GitHub Pages（メイン：画像・ブラシ版）: `https://zenkanay.github.io/coloring-formula-art/`
  - GitHub Pages（点版・独立アプリ）: `https://zenkanay.github.io/coloring-formula-art/points/`

---

## 2. ディレクトリ構成と主要ファイル

| パス | 役割 |
| :--- | :--- |
| `src/core.js` | 数式生成・画像マスク解析の中核エンジン（ピュア JS・ブラウザ互換） |
| `src/renderer.js` | UI 制御、手描きキャンバス（黒ブラシ/消しゴム）、全解像度チャンク描画、数式出力/保存 |
| `src/index.html` | アプリ UI マークアップ（ツールバー・キャンバス・サイドバー・下部数式バー） |
| `src/styles.css` | レスポンシブスタイル、スクロール・縦リサイズ対応の数式表示欄 |
| `src/icon.png`, `src/icon.svg`, `src/manifest.webmanifest` | Web/PWA 用アイコンおよびマニフェスト |
| `src/points/` | 旧・点打ち版（コミット `57f4607` 由来）の独立 Web アプリ一式（`dist-web/points/` へ配信） |
| `electron/main.js`, `electron/preload.js` | Electron ウィンドウ起動、`dialog:openImageFile` / `clipboard:writeText` IPC |
| `scripts/serve-web.mjs` | 開発用ローカル静的サーバー（`npm run web`、`http://127.0.0.1:4173/`、`/points/` 対応） |
| `scripts/build-web.mjs` | `src/` の 7 アセット + `src/points/` の 4 アセット + `.nojekyll` を `dist-web/` にビルド（`npm run build:web`） |
| `tests/core.test.mjs` | `node --test` ベースのユニットテスト（現在 33 テストすべて合格） |
| `MECHANISM.md` | アルゴリズム全体の技術解説ドキュメント |
| `app.py`, `core.py`, `tests/test_core.py` | **旧 Python プロトタイプ**（現在の本体は `src/` の JS 実装） |

### `src/core.js` の主要パイプライン
1. **セル抽出（`extractMeshCellsFromMask`）**: 列スキャンと厳密 1 対 1 トポロジー連結（分岐・合流・`jumpTol = 0.16 * effectiveSpan` 超の段差のみで分割）、`stitchAdjacentCells` による 1 列ノイズ偽分割の再結合、`alignTouchingCellBounds` による隣接セル窓境界の中点接合。
2. **適応点選択と安定化ガウス RBF（`selectAdaptiveCellIndices` / `computeStableSigmas` / `fitCellRbfDense`）**: 最小点数（デフォルト `12`、設定可能 `2〜32`）〜最大 `32` 点を適応選択。左右間隔の幾何平均＋隣接比 `1.6` 倍平滑化のガウス幅を用い、全スキャン列＋中点列への重み付き正則化最小二乗と局所オーバーシュート監視（`lam *= 4` 自動再求解）でギブス現象による下向き針状スパイクを防ぐ。
3. **高さスキャン合成（`buildImageMeshColoringModel` / `buildHeightScanEngine`）**: 全域 $C^\infty$ 滑らかなコサイン走査曲線 $s(x)$ 、コーシー重み $q_i(x)$ 、純度減衰 $P(x)^6$ により、白い隙間・境界での振動を抑えつつ 1 本の $y = f(x)$ へ統合。 $m_i(x)$ と $h_i(x)$ は係数レベルで事前合成済み。
4. **出力フォーマッタ**:
   - `formatMeshFormula`: `desmos` / `text` / `python` / `markdown`（`useHelpers` オプション対応）
   - `formatMeshFormulaParts`: 補助式ありモード用の行単位データ `{ id, label, formula, isFinal }[]` 出力
   - `formatMarkdownFormula`: `\begin{aligned}` と固定サイズデリミタ（`\Bigl` / `\Bigr` / `\bigl` / `\bigr`）で安全に改行整形された Markdown 出力

---

## 3. 最新の変更サマリー（`051335d` 以降）

- **`main` / `gh-pages` へ反映済みの追加・修正内容**:
  1. **Markdown (`.md`) 出力・保存機能の追加**（[src/core.js](./src/core.js), [src/index.html](./src/index.html), [src/renderer.js](./src/renderer.js), [tests/core.test.mjs](./tests/core.test.mjs)）
     - 出力形式 `#select-format` に `Markdown (.md)` を追加し、`formatMarkdownFormula` で改行整形した LaTeX Markdown を生成。
     - `#btn-download-md`（`.md を保存`）ボタンからブラウザ上で直接 `.md` ファイルをダウンロード可能。
     - ※ 一時的にサイト内 KaTeX プレビューモーダルを試作しましたが、ユーザー要望により**削除済み**（`katex` アンインストール、`src/vendor/` 削除、`package.json` / `package-lock.json` 復元済み）。
  2. **下部数式欄のスクロール・縦リサイズ修正**（[src/styles.css](./src/styles.css), [src/renderer.js](./src/renderer.js)）
     - `#formula-output`（1 本数式 / Markdown）および `.formula-parts-list`（補助式一覧）に明示的な高さ・`overflow-y: auto`・`overscroll-behavior: contain`・`touch-action: pan-y`・`resize: vertical` を設定し、`.formula-part-row` に `flex-shrink: 0` を追加。
  3. **旧・点打ち版を別ページ（`/points/`）として公開復活**（[src/points/](./src/points/), [scripts/build-web.mjs](./scripts/build-web.mjs), [scripts/serve-web.mjs](./scripts/serve-web.mjs)）
     - コミット `57f4607` の点版（点を打つ / 曲線で分ける / 点を移動 / インポート）を独立した静的ページ `dist-web/points/` としてビルド・デプロイし、メイン版とは別 URL で開けるように分離。

---

## 4. 確定済みの仕様・ユーザー制約（維持すべき事項）

1. **白黒 2 値専用**: グレースケール濃淡機能はユーザー指示により廃止済み。再導入しないこと。
2. **手打ち点モードなし**: 画像読み込みと黒ブラシ/消しゴム描画のみ。
3. **ブラウザ完全互換の維持**: `src/` 配下に Node.js / Electron 固有 API を直接書かないこと（Electron 機能は `window.electronAPI` の有無で分岐）。
4. **品質優先（間引き禁止）**: `drawCanvas` では軽量化のためにサンプル間引きを行わず、最大 400 万点のチャンク描画（`requestAnimationFrame` 分割）を維持する。
5. **UI デフォルト値・挙動**:
   - 細かさ（セル上限）: デフォルト無制限（`Infinity`）
   - セル最小点数: デフォルト `12`（範囲 `2〜32`）
   - 画像読み込み解像度: デフォルト `640`（`320 / 640 / 1024`）
   - `数式パラメータ` セクション: デフォルトで閉じる
   - `補助式あり（軽量出力）`（`#chk-helper-formulas`）: デフォルト OFF
   - 画像読み込み直後は下絵のみ表示（ユーザーが `関数を生成` を押してから数式生成）
   - キャンバス枠線はデフォルト表示（凡例から表示切替可）
   - ズーム範囲: `1e-4` 〜 `1e7`
6. **Desmos 補助式仕様の罠に注意**:
   - `fmt === "desmos"` かつ `useHelpers: true`（`formatMeshFormulaParts`）では、Desmos 2D が 1 変数関数をすべて自動描画してしまうのを防ぐため、意図的に **2 変数関数 `s(x,u), m_{i}(x,u), ...`** とし、最終式 `y = ...` 内だけ `u = 0`（例: `M(x,0)`）で評価しています。1 変数 `(x)` に戻さないこと。
   - 一方、`fmt === "markdown"` の補助式表示は人間が読む文書向けなので通常の 1 変数表記 `s(x), m_{i}(x), ...` を使います。
7. **応答言語ルール（グローバルルール）**:
   - ユーザーへの報告・説明・要約は自然な日本語で記述し、コード・ターミナルコマンド・パッケージ名・エラーメッセージは英語のまま維持すること。

---

## 5. コマンド・検証手順（Windows PowerShell 5.1）

> **注意**: シェルは Windows PowerShell 5.1 です。`&&` や `||` は使わず `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }` を使用してください。

```powershell
# 構文チェック
node --check src/core.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node --check src/renderer.js

# ユニットテスト実行（33 件）
npm test

# 静的 Web アプリ開発サーバー起動（http://127.0.0.1:4173/）
npm run web

# 本番用静的アセットビルド（dist-web/）
npm run build:web

# Electron デスクトップアプリ起動
npm start
```

---

## 6. 既知のハマりどころ・運用ノウハウ

1. **Windows での `git push` ハング対策**:
   - 素の `git push` を実行すると Windows Git Credential Manager のポップアップ待ちでハングすることがあります。必ず以下の非対話コマンドで `gh` 認証を使うこと：
     ```powershell
     $env:GIT_TERMINAL_PROMPT='0'; git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push origin main
     ```
2. **GitHub Pages デプロイ方法（`gh-pages` ブランチ方式）**:
   - `gh` トークンのスコープに `workflow` が無いため、`.github/workflows/*.yml` はプッシュできません。
   - `npm run build:web` 後、`$env:TEMP` 配下に一時的な `git worktree` を `origin/gh-pages` から作成し、`dist-web\` の中身（`.nojekyll` 含むドットファイルも）をコピーしてコミット・プッシュし、完了後に `git worktree remove --force` で削除してください。
3. **GitHub Markdown インライン数式 `$ ... $` の崩れ防止**:
   - `$` が日本語の全角文字・句読点・括弧（`（$`, `$）`, `$、`, `$。`）や太字 `**$` に直接隣接すると GitHub の MathJax パーサが数式認識に失敗します。必ず前後に半角スペースを入れてください。
4. **TeX `aligned` 環境での改行ルール**:
   - `\left( ... \right)` をまたいで `\\` 改行すると KaTeX / LaTeX で構文エラーになります。複数行にまたがる括弧には `\Bigl( ... \Bigr)` や `\bigl( ... \bigr)` を使用してください（`tests/core.test.mjs` の `formatMarkdownFormula` テストで毎行 `\left`/`\right` バランスを自動検査しています）。
