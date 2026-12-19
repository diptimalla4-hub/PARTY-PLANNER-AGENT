import type { VoiceResult } from '../api/client';

export type ScreenId = 'home' | 'chat' | 'voice';

export interface PartyEvent {
  name: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  isError?: boolean;
  attachmentName?: string;
  actions?: VoiceResult['actions'];
  needsConfirmation?: boolean;
  confirmationCode?: string;
}
