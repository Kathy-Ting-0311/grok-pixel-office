// Results: one per OpenMausBot turn (request → outcome), synced from the real conversation. Shared types.

export type ResultStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type ResultType = 'text' | 'markdown' | 'image' | 'file';

export type ResultEntry = {
  id: number;
  /** `mausbot:<botId>:<taskId>:<requestMessageId>` — the stable sync key. */
  key: string;
  title: string;
  botId: string;
  botName: string;
  /** Office character mapped to the bot, when known. */
  agent?: string;
  /** Group-chat results: the room it was posted in. */
  roomId?: string;
  roomName?: string;
  taskId: string;
  time: string;
  status: ResultStatus;
  type: ResultType;
  /** Number of files. */
  artifacts: number;
  /** First image artifact, for grid thumbnails. */
  thumb?: string;
  pinned: boolean;
  read: boolean;
};

export type ResultRecord = {
  id: number;
  key: string;
  title: string;
  /** The user's request, attachment tags removed. */
  request: string;
  /** The bot's final text reply for the turn. */
  output: string;
  output_type: 'markdown' | 'text';
  status: ResultStatus;
  error?: string;
  botId: string;
  botName: string;
  /** Group-chat results: the OpenMausBot room (the conversation `taskId` is one of its threads). */
  roomId?: string;
  roomName?: string;
  agent?: string;
  taskId: string;
  requestId: string;
  replyId?: string;
  created_at: string;
  finished_at?: string;
  artifactIds: string[];
  artifactKinds: Record<string, string>;
  /** OpenMausBot message ids that carried the files (with `taskId`, the conversation, and `botId`). */
  fileMessageIds?: string[];
};
