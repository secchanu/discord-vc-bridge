# Discord VC Bridge

[![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Discord.js](https://img.shields.io/badge/Discord.js-5865F2?logo=discord&logoColor=white)](https://discord.js.org/)
[![Node.js](https://img.shields.io/badge/Node.js-43853D?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](https://choosealicense.com/licenses/mit/)

複数のDiscord Botを使用して、異なるVCの音声を同時に聴くためのシステムです。

## 📋 使用方法（Botユーザー向け）

### 基本操作

1. **VCに参加**
2. **`/panel` コマンドを実行**
3. **「接続」ボタンで音声ソースVCを選択**
4. **音声ボタンでON/OFF切り替え**
5. **「切断」ボタンで終了**

### 機能

- 複数VCからの同時音声取得（最大20チャンネル＝サブBot数）
- スラッシュコマンド `/panel` による操作
- 個別チャンネルの音声ON/OFF（即時反映）
- VCが25個を超えるサーバーでのページング選択
- 日本語・英語対応

### 制限事項

- **同時に使用できるブリッジは1つです**（出力役のメインBotが1つのため。Botは1サーバーにつき同時に1つのVCにしか参加できません）
- ステージチャンネルには対応していません
- 操作パネルの有効期間は最大14分です（Discordのインタラクション有効期限による制限。`/panel` で再度開けます）
- 音声の受信はDiscordが公式にサポートする機能ではないため、Discord側の仕様変更により動作しなくなる可能性があります

---

## 🚀 セットアップ（Bot管理者向け）

### 必要要件

- Node.js（LTS推奨）
- Discord Bot 2つ以上（メイン1つ + サブ1つ以上）

### 1. インストール

```bash
git clone https://github.com/secchanu/discord-vc-bridge.git
cd discord-vc-bridge
npm install
```

### 2. Discord Bot作成

[Discord Developer Portal](https://discord.com/developers/applications)で2つ以上のBotを作成。

**必要な権限:**

**メインBot:**

- View Channels (チャンネル・メンバー情報の取得)
- Send Messages (インタラクションレスポンス)
- Connect (VCへの接続)
- Speak (音声出力)
- Use Voice Activity (音声検出)
- Use Slash Commands (パネル操作)

**サブBot:**

- View Channels (VCへの接続に必要)
- Connect (VCへの接続)
- Use Voice Activity (音声検出)

### 3. 設定

```bash
cp .env.example .env
```

`.env`ファイルを編集:

```env
DISCORD_TOKEN_MAIN=your_main_bot_token_here
DISCORD_TOKEN_SUB_1=your_sub_bot_1_token_here
DISCORD_TOKEN_SUB_2=your_sub_bot_2_token_here
# ... 最大 DISCORD_TOKEN_SUB_20 まで
GUILD_ID=your_guild_id_here
LANGUAGE=ja
LOG_LEVEL=INFO
```

### 4. 起動

```bash
npm run build
npm start
```

### 設定オプション

```env
LOG_LEVEL=INFO                  # ERROR, WARN, INFO, DEBUG
VOICE_CONNECTION_TIMEOUT=30000  # VC接続のタイムアウト (ms)
PANEL_TIMEOUT=840000            # パネルの有効期間 (ms, 最大14分)
```

**注意**: 同時接続数はサブボット数で決まります。`DISCORD_TOKEN_SUB_3`、`DISCORD_TOKEN_SUB_4`等を追加して増やせます。

**サブボット数上限**: Discord UIの制限（ボタン4行×5個）により、最大20個のサブボット（`DISCORD_TOKEN_SUB_1`〜`DISCORD_TOKEN_SUB_20`）まで対応しています。

---

## 🏗️ 開発者向け情報

### システム構成

```mermaid
graph TB
    subgraph "Discord VCs"
        OUT[Output VC<br/>ユーザーが聴く場所]
        SRC1[Source VC 1]
        SRC2[Source VC 2...]
    end

    subgraph "Bots"
        MB[Main Bot<br/>UI + 音声出力]
        SB1[Sub Bot 1<br/>音声受信]
        SB2[Sub Bot 2<br/>音声受信]
    end

    subgraph "Core"
        BM[BridgeManager<br/>ブリッジの生成・排他制御]
        BR[Bridge<br/>1接続のライフサイクル]
        POOL[BotPool<br/>サブBotの貸出/返却]
    end

    subgraph "Audio Pipeline (20ms固定クロック)"
        CR1[ChannelReceiver 1<br/>話者別デコード+キュー]
        CR2[ChannelReceiver 2<br/>話者別デコード+キュー]
        MIX[Mixer<br/>PCM合成→Opusエンコード<br/>無音時はサイレンスフレーム]
    end

    MB --> OUT
    SB1 --> SRC1
    SB2 --> SRC2
    SRC1 -.->|Opus packets| CR1
    SRC2 -.->|Opus packets| CR2
    CR1 --> MIX
    CR2 --> MIX
    MIX -->|連続Opusストリーム| MB
    BM --> BR
    BR --> POOL
    BR --> MIX
```

### 音声パイプラインの設計

- **20ms固定クロック**: `Mixer` がブリッジごとに1本のクロックを持ち、各tickで全話者のPCMフレームを合成して1回だけOpusエンコードします。誰も話していない間は事前定義のOpusサイレンスフレームを書き込み（エンコード不要）、出力ストリームを途切れさせません
- **話者別デコーダ**: Opusデコーダはステートフルなため、`ChannelReceiver` が話者ごとに専用のデコーダと小さなジッタバッファ（200ms）を保持します
- **単一の長寿命AudioResource**: 接続期間中、AudioPlayerには1本のリソースを流し続けます（リソースの作り直しによる音切れなし）
- **音声OFF**: ミキサー側ミュート（即時）に加え、`rejoin()` によるself-deafenでDiscordからのパケット送信自体を停止します（接続は破棄しません）

### モジュール構成

| モジュール                      | 役割                                                        |
| ------------------------------- | ----------------------------------------------------------- |
| `src/index.ts`                  | 起動・コマンド登録・シグナル処理                            |
| `src/config.ts`                 | 環境変数の読み込みと検証                                    |
| `src/bots/BotPool.ts`           | サブBotの初期化・貸出・返却（リークしない設計）             |
| `src/bridge/BridgeManager.ts`   | ブリッジの生成と同時数制御                                  |
| `src/bridge/Bridge.ts`          | 1ブリッジのライフサイクル（接続・切替・解体・異常時の復旧） |
| `src/bridge/voice.ts`           | VC接続ヘルパー（エラーハンドラ必須化・切断時の復旧待ち）    |
| `src/audio/Mixer.ts`            | 20msクロックでのPCM合成・リミッタ・Opusエンコード           |
| `src/audio/ChannelReceiver.ts`  | ソースVCの受信・話者別デコード・ジッタバッファ              |
| `src/ui/panel.ts`               | `/panel` UI（ページング・失効処理）                         |
| `src/i18n.ts` / `src/logger.ts` | 多言語対応・構造化ログ                                      |

### 技術スタック

- **discord.js v14**: Discord API
- **@discordjs/voice v0.19**: 音声処理とストリーミング（DAVEプロトコル対応）
- **@discordjs/opus**: ネイティブOpusエンコード/デコード
- **@snazzah/davey**: DAVEプロトコル（音声E2EE）サポート
- **sodium-native**: 音声パケットの暗号化
- **TypeScript / ESLint / Prettier**

---

## 👨‍💻 開発者向け

### 開発コマンド

```bash
npm run dev        # 開発モード（ホットリロード）
npm run build      # TypeScriptビルド
npm run start      # 本番起動

# コード品質チェック
npm run lint       # ESLintチェック
npm run lint:fix   # ESLint自動修正
npm run format     # Prettierフォーマット
npm run typecheck  # TypeScript型チェック
npm run check-all  # 全体チェック（format + lint + typecheck）
```

## 📄 ライセンス

MIT License
