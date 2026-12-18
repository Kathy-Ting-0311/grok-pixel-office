import { createDefaultLayout } from '../../../shared/layout';
import { defaultAppearance, hireBot, syncedBot } from '../../../shared/roster';
import { assignDesk } from '../../../shared/staffing';
import type { BotEvent } from '../../../shared/types';
import { defaultSettings, useStore } from '../store';
import { world } from '../systems/world';

export const sampleTeam = [
  {
    id: 'demo-ada',
    name: 'Ada',
    role: 'Researcher',
    bio: 'Collects references and checks the details.',
  },
  { id: 'demo-jun', name: 'Jun', role: 'Designer', bio: 'Turns ideas into sketches for the team.' },
  {
    id: 'demo-mira',
    name: 'Mira',
    role: 'Writer',
    bio: 'Writes updates and makes the next steps clear.',
  },
  {
    id: 'demo-sol',
    name: 'Sol',
    role: 'Project coordinator',
    bio: 'Keeps track of what is ready for review.',
  },
];

export function loadSampleOffice() {
  const bots = sampleTeam.map(syncedBot);
  let layout = createDefaultLayout();
  for (const bot of bots) {
    const assigned = assignDesk(layout, bot.id, true);
    if (!('error' in assigned)) layout = assigned.layout;
    hireBot(bot);
  }
  const appearances = Object.fromEntries(bots.map((bot) => [bot.id, defaultAppearance(bot)]));
  useStore.setState({ layout, appearances, settings: defaultSettings() });
  for (const bot of bots) world.addBot(bot.id, bot.trait, bot.isChief);

  const now = Date.now();
  const events: Omit<BotEvent, 'source' | 'timestamp'>[] = [
    {
      id: 'demo-1',
      botId: 'demo-ada',
      taskId: 'references',
      type: 'task_started',
      payload: { title: 'Gather references for the office refresh', progress: 0.6 },
    },
    {
      id: 'demo-2',
      botId: 'demo-jun',
      taskId: 'sketches',
      type: 'task_started',
      payload: { title: 'Sketch two reception layouts', progress: 0.35 },
    },
    {
      id: 'demo-3',
      botId: 'demo-mira',
      taskId: 'update',
      type: 'task_completed',
      payload: {
        title: 'Draft the weekly update',
        summary: 'The draft covers the office refresh and lists two decisions for Friday.',
      },
    },
    {
      id: 'demo-4',
      botId: 'demo-sol',
      taskId: 'review',
      type: 'task_created',
      payload: { title: 'Schedule the layout review' },
    },
  ];
  useStore.getState().ingest(
    events.map((event, index) => ({
      ...event,
      source: 'simulated',
      timestamp: new Date(now - (events.length - index) * 1000).toISOString(),
    })),
    { snapshot: true },
  );
}
