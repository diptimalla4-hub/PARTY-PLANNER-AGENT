import { sendChatMessage } from '../api/client';
import type { Message } from '../types/party';

export interface AskAssistantOptions {
  onChunk?: (accumulatedText: string) => void;
  signal?: AbortSignal;
}

export async function askAssistant(
  message: string,
  history: Message[],
  options?: AskAssistantOptions,
): Promise<string> {
  const result = await sendChatMessage(
    message,
    history.slice(-20).map(({ role, content }) => ({ role, content })),
    options?.signal,
  );
  options?.onChunk?.(result.reply);
  return result.reply;
}
