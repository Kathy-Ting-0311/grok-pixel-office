/**
 * A trimmed `openmausbot models --json` document, in the exact shape OpenMausBot 0.1.194 prints
 * (recorded from an isolated harness; ids and labels kept, most engines and models dropped).
 */
export const MODELS_DOC = {
  instances: [
    {
      instanceId: 'kimi',
      driverKind: 'kimiAgent',
      displayName: 'Kimi',
      snapshot: { state: 'unavailable' },
      models: {
        default: 'kimi-code/k3',
        options: [
          { id: 'kimi-code/k3', label: 'Kimi K3' },
          { id: 'kimi-code/k3-256k', label: 'Kimi K3 256K' },
        ],
      },
      capabilities: { images: true },
      access: 'subscription',
    },
    {
      instanceId: 'claude',
      driverKind: 'claude',
      displayName: 'Claude',
      snapshot: { state: 'available' },
      models: {
        default: 'claude-sonnet-5-5',
        options: [
          { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', contextWindow: 1000000 },
          { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', contextWindow: 200000 },
        ],
      },
      capabilities: { images: true },
      access: 'subscription',
    },
    {
      instanceId: 'codex',
      driverKind: 'codex',
      displayName: 'Codex',
      snapshot: { state: 'available' },
      models: {
        default: 'gpt-6.2-sol',
        options: [
          {
            id: 'gpt-6.2-sol',
            label: 'GPT-6.2-Sol',
            effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          },
          {
            id: 'gpt-6.2-sol+priority',
            label: 'GPT-6.2-Sol · Fast',
            effortLevels: ['low', 'medium', 'high'],
          },
        ],
      },
      capabilities: { images: true },
      access: 'subscription',
    },
    {
      instanceId: 'hermes',
      driverKind: 'hermes',
      displayName: 'Hermes',
      snapshot: { state: 'available' },
      models: {
        default: 'hermes-default',
        options: [
          { id: 'hermes-default', label: 'anthropic/claude-opus-4.6 (Hermes config)', custom: true },
          { id: 'auto:anthropic/claude-opus-4.6', label: 'Auto · anthropic/claude-opus-4.6', custom: true },
        ],
      },
      capabilities: {},
      access: 'custom',
    },
    {
      instanceId: 'xaiApi',
      driverKind: 'openaiCompat',
      displayName: 'xAI',
      snapshot: { state: 'unavailable' },
      models: { default: 'grok-4.7', options: [{ id: 'grok-4.7', label: 'Grok 4.7', contextWindow: 500000 }] },
      capabilities: {},
      access: 'api',
    },
  ],
};

/** The same document after the person connects xAI in OpenMausBot (an engine changed state). */
export function withXaiConnected() {
  const doc = structuredClone(MODELS_DOC);
  doc.instances.find((i) => i.instanceId === 'xaiApi')!.snapshot.state = 'available';
  return doc;
}
