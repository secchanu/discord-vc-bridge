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

- 複数VCからの同時音声取得
- スラッシュコマンド `/panel` による操作
- 個別チャンネルの音声制御
- 日本語・英語対応

---

## 🚀 セットアップ（Bot管理者向け）

### 必要要件

- Node.js（LTS推奨）
- Discord Bot 2つ以上（メイン1つ + サブ1つ以上）
- FFmpeg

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

#### ログレベル

```env
LOG_LEVEL=INFO  # ERROR, WARN, INFO, DEBUG
```

#### パフォーマンス調整

```env
AUDIO_MIXING_INTERVAL=50
VOICE_CONNECTION_TIMEOUT=30000
PANEL_TIMEOUT=900000
```

**注意**: 同時接続数はサブボット数で決まります。`DISCORD_TOKEN_SUB_3`、`DISCORD_TOKEN_SUB_4`等を追加して増やせます。

**サブボット数上限**: Discord UIの制限により、最大20個のサブボット（`DISCORD_TOKEN_SUB_1`〜`DISCORD_TOKEN_SUB_20`）まで対応しています。

---

## 🏗️ 開発者向け情報

### システム構成

```mermaid
graph TB
    subgraph "Discord VCs (最大20チャンネル対応)"
        VC1[Your VC<br/>Output Channel]
        VC2[Source VC1<br/>Audio Collection]
        VC3[Source VC2<br/>Audio Collection]
        VC4[Source VC3+<br/>...]
    end

    subgraph "Bot Management Layer"
        BM[BotManager<br/>• Sub Bot Pool<br/>• Resource Management]
        CM[ConnectionManager<br/>• VC Connection<br/>• Lifecycle Management]
    end

    subgraph "Bot Instances (1+最大20)"
        MB[Main Bot<br/>• Slash Commands<br/>• Audio Output<br/>• UI Panel]
        SB1[Sub Bot 1<br/>Audio Input]
        SB2[Sub Bot 2<br/>Audio Input]
        SBN[Sub Bot N<br/>...]
    end

    subgraph "Audio Processing"
        ASM[AudioStreamManager<br/>• Stream Handling<br/>• Bot Coordination]
        AM[AudioMixer<br/>• Multi-Stream Mixing<br/>• Volume Normalization<br/>• Opus Encoding]
    end

    subgraph "User Interface"
        SC[SlashCommand<br/>• Panel Management<br/>• Multi-row Layout]
        I18N[I18n<br/>• Japanese/English]
    end

    subgraph "Error & Logging"
        EH[ErrorHandler<br/>• User Feedback<br/>• Error Recovery]
        LOG[Logger<br/>• Structured Logging<br/>• Debug Info]
    end

    BM --> SB1
    BM --> SB2
    BM --> SBN
    CM --> MB
    CM --> ASM

    MB --> VC1
    SB1 --> VC2
    SB2 --> VC3
    SBN --> VC4

    SB1 -.->|Opus Stream| ASM
    SB2 -.->|Opus Stream| ASM
    SBN -.->|Opus Stream| ASM
    ASM --> AM
    AM -->|Mixed Audio| MB

    SC --> CM
    EH --> LOG
    SC --> I18N
```

### システムアーキテクチャ

**コア管理:**

- **ConnectionManager**: VC接続とライフサイクル管理
- **BotManager**: サブボット群の初期化・管理・解放

**音声処理:**

- **AudioStreamManager**: 音声ストリーム処理とミキシング
- **AudioMixer**: 複数音声ストリームの合成

**ユーザーインターフェイス:**

- **SlashCommand**: Discord スラッシュコマンド処理
- **I18n**: 多言語対応（日本語・英語）

**エラー処理・ログ:**

- **ErrorHandler**: 統一されたエラー処理とユーザーフィードバック
- **Logger**: 構造化ログとデバッグ情報出力

### 技術スタック

- **Discord.js**: Discord API
- **@discordjs/voice**: 音声処理とストリーミング
- **OpusScript**: 音声エンコーディング
- **TypeScript**: 型安全な開発
- **ESLint + Prettier**: コード品質管理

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
