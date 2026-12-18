/** OpenMausBot's rooms changed (made, edited or deleted there or here). No imports: safe from any module. */
export const workspaceSignal = { listeners: new Set<() => void>() };
/** A conversation's messages changed on the server (thread id: bot id or `channel:<room id>`). */
export const threadSignal = { listeners: new Set<(id: string) => void>() };
