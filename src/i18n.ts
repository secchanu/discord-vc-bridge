export type Language = 'ja' | 'en';

interface Messages {
  panel: {
    description: string;
    title: string;
    notConnected: string;
    busy: string;
    busyProcessing: string;
    connect: string;
    disconnect: string;
    refresh: string;
    close: string;
    help: string;
    helpText: string;
    closed: string;
    connecting: string;
    expired: string;
    bridgeEnded: string;
    selectPlaceholder: string;
    prev: string;
    next: string;
    back: string;
    outputChannel: string;
    sourceChannels: string;
  };
  connect: {
    notInVoice: string;
    unsupportedChannel: string;
    noAvailableChannels: string;
    membersCount: string;
    botShortage: string;
    botNotInGuild: string;
    channelGone: string;
    error: string;
  };
  errors: {
    commandError: string;
    notReady: string;
    guildOnly: string;
  };
}

const messages: Record<Language, Messages> = {
  ja: {
    panel: {
      description: 'VC Bridgeコントロールパネルを開く',
      title: 'VC Bridge コントロールパネル',
      notConnected: '現在接続していません。「接続」ボタンをクリックして開始してください。',
      busy: '現在 {user} さんが <#{channel}> で使用中です。終了までお待ちください。',
      busyProcessing: '他のユーザーが接続処理中です。しばらくしてからお試しください。',
      connect: '接続',
      disconnect: '切断',
      refresh: '更新',
      close: '閉じる',
      help: 'ヘルプ',
      helpText:
        'VC Bridgeは他のVCの音声を現在のVCで聴くことができます。\n\n1. VCに参加\n2. 「接続」ボタンをクリック\n3. 聴きたいVCを選択\n4. 音声ボタンでON/OFF切り替え',
      closed: 'パネルを閉じました。',
      connecting: '接続中...',
      expired: 'パネルの有効期限が切れました。`/panel` で再度開いてください。',
      bridgeEnded: '接続が予期せず終了しました。`/panel` から再接続してください。',
      selectPlaceholder: '聴きたいチャンネルを選択（最大 {max} 個）',
      prev: '前へ',
      next: '次へ',
      back: '戻る',
      outputChannel: '出力チャンネル',
      sourceChannels: 'ソースチャンネル',
    },
    connect: {
      notInVoice: '先にボイスチャンネルに参加してください。',
      unsupportedChannel:
        'このタイプのチャンネルには対応していません。通常のボイスチャンネルに参加してください。',
      noAvailableChannels: '利用可能なボイスチャンネルがありません。',
      membersCount: '人',
      botShortage: '利用可能なサブBotが不足しています（利用可能: {available}）。',
      botNotInGuild: 'サブBotがこのサーバーに招待されていません。管理者に連絡してください。',
      channelGone: '選択したチャンネルが見つかりませんでした。もう一度お試しください。',
      error: '接続中にエラーが発生しました。',
    },
    errors: {
      commandError: 'コマンドの実行中にエラーが発生しました。',
      notReady: '起動処理中です。しばらくしてからお試しください。',
      guildOnly: 'このコマンドはサーバー内でのみ使用できます。',
    },
  },
  en: {
    panel: {
      description: 'Open VC Bridge control panel',
      title: 'VC Bridge Control Panel',
      notConnected: 'Not connected. Click "Connect" button to start.',
      busy: '{user} is currently using the bridge in <#{channel}>. Please wait until they finish.',
      busyProcessing: 'Another user is currently connecting. Please try again shortly.',
      connect: 'Connect',
      disconnect: 'Disconnect',
      refresh: 'Refresh',
      close: 'Close',
      help: 'Help',
      helpText:
        'VC Bridge allows you to listen to audio from other voice channels in your current channel.\n\n1. Join a VC\n2. Click "Connect" button\n3. Select channels to listen\n4. Toggle audio with buttons',
      closed: 'Panel closed.',
      connecting: 'Connecting...',
      expired: 'This panel has expired. Run `/panel` again to open a new one.',
      bridgeEnded: 'The connection ended unexpectedly. Run `/panel` to reconnect.',
      selectPlaceholder: 'Select channels to listen (up to {max})',
      prev: 'Prev',
      next: 'Next',
      back: 'Back',
      outputChannel: 'Output Channel',
      sourceChannels: 'Source Channels',
    },
    connect: {
      notInVoice: 'Please join a voice channel first.',
      unsupportedChannel:
        'This channel type is not supported. Please join a regular voice channel.',
      noAvailableChannels: 'No available voice channels.',
      membersCount: 'members',
      botShortage: 'Not enough sub bots available (available: {available}).',
      botNotInGuild: 'A sub bot has not been invited to this server. Please contact an admin.',
      channelGone: 'A selected channel could not be found. Please try again.',
      error: 'An error occurred while connecting.',
    },
    errors: {
      commandError: 'An error occurred while executing the command.',
      notReady: 'The bot is still starting up. Please try again shortly.',
      guildOnly: 'This command can only be used in a server.',
    },
  },
};

export class I18n {
  constructor(private language: Language = 'ja') {}

  setLanguage(language: Language): void {
    this.language = language;
  }

  getLanguage(): Language {
    return this.language;
  }

  t(key: string, params?: Record<string, string | number>): string {
    const keys = key.split('.');
    let value: unknown = messages[this.language];

    for (const k of keys) {
      if (value && typeof value === 'object' && k in value) {
        value = (value as Record<string, unknown>)[k];
      } else {
        return key;
      }
    }

    if (typeof value !== 'string') {
      return key;
    }

    if (params) {
      return value.replace(/{(\w+)}/g, (match, paramKey: string) => {
        const param = params[paramKey];
        return param !== undefined ? String(param) : match;
      });
    }

    return value;
  }
}

export const i18n = new I18n();
