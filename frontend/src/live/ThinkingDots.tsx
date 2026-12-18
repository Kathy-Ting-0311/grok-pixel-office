export function ThinkingDots({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={compact ? 'thinking-dots thinking-dots-compact' : 'thinking-dots'}
      role="status"
      aria-label="Bot is working"
      data-testid={compact ? undefined : 'thinking-dots'}
    >
      <i /><i /><i /><i />
    </span>
  );
}
