export type Language = 'ja' | 'en';

interface Messages {
  commands: {
    panel: {
      description: string;
      title: string;
      notConnected: string;
      connect: string;
      disconnect: string;
      refresh: string;
      close: string;
      help: string;
      helpText: string;
      closed: string;
      connecting: string;
    };
    connect: {
      notInVoice: string;
      noAvailableChannels: string;
      selectChannels: string;
      membersCount: string;
      botShortage: string;
      error: string;
    };
    status: {
      outputChannel: string;
      sourceChannels: string;
    };
  };
  errors: {
    commandError: string;
    invalidMember: string;
    validation: string;
    connection: string;
    permission: string;
    resource: string;
  };
}

const messages: Record<Language, Messages> = {
  ja: {
    commands: {
      panel: {
        description: 'VC Bridgeコントロールパネルを開く',
        title: 'VC Bridge コントロールパネル',
        notConnected: '現在接続していません。「接続」ボタンをクリックして開始してください。',
        connect: '接続',
        disconnect: '切断',
        refresh: '更新',
        close: '閉じる',
        help: 'ヘルプ',
        helpText:
          'VC Bridgeは他のVCの音声を現在のVCで聴くことができます。\n\n1. VCに参加\n2. 「接続」ボタンをクリック\n3. 聴きたいVCを選択\n4. 音声ボタンでON/OFF切り替え',
        closed: 'パネルを閉じました。',
        connecting: '接続中...',
      },
      connect: {
        notInVoice: '先にボイスチャンネルに参加してください。',
        noAvailableChannels: '利用可能なボイスチャンネルがありません。',
        selectChannels: '最大{max}個のチャンネルを選択',
        membersCount: '人',
        botShortage: 'Bot不足のため、{index}個目のチャンネルに接続できません。',
        error: '接続中にエラーが発生しました。',
      },
      status: {
        outputChannel: '出力チャンネル',
        sourceChannels: 'ソースチャンネル',
      },
    },
    errors: {
      commandError: 'コマンドの実行中にエラーが発生しました。',
      invalidMember: '無効なメンバーです。',
      validation: '入力値に問題があります。',
      connection: '接続エラーが発生しました。',
      permission: '権限が不足しています。',
      resource: 'リソースが不足しています。',
    },
  },
  en: {
    commands: {
      panel: {
        description: 'Open VC Bridge control panel',
        title: 'VC Bridge Control Panel',
        notConnected: 'Not connected. Click "Connect" button to start.',
        connect: 'Connect',
        disconnect: 'Disconnect',
        refresh: 'Refresh',
        close: 'Close',
        help: 'Help',
        helpText:
          'VC Bridge allows you to listen to audio from other voice channels in your current channel.\n\n1. Join a VC\n2. Click "Connect" button\n3. Select channels to listen\n4. Toggle audio with buttons',
        closed: 'Panel closed.',
        connecting: 'Connecting...',
      },
      connect: {
        notInVoice: 'Please join a voice channel first.',
        noAvailableChannels: 'No available voice channels.',
        selectChannels: 'Select up to {max} channels',
        membersCount: 'members',
        botShortage: 'Cannot connect to channel {index} due to bot shortage.',
        error: 'An error occurred while connecting.',
      },
      status: {
        outputChannel: 'Output Channel',
        sourceChannels: 'Source Channels',
      },
    },
    errors: {
      commandError: 'An error occurred while executing the command.',
      invalidMember: 'Invalid member.',
      validation: 'Invalid input values.',
      connection: 'Connection error occurred.',
      permission: 'Insufficient permissions.',
      resource: 'Insufficient resources.',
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
        // Translation key not found - fallback to key
        return key;
      }
    }

    if (typeof value !== 'string') {
      // Translation value is not a string - fallback to key
      return key;
    }

    if (params) {
      return value.replace(/{(\w+)}/g, (match, paramKey) => {
        return (params as Record<string, unknown>)[paramKey as string]?.toString() || match;
      });
    }

    return value;
  }

  getMessages(): Messages {
    return messages[this.language];
  }
}

export const i18n = new I18n();
