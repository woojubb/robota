import { A2UI_BASIC_CATALOG, toA2UIActionPart } from '@robota-sdk/agent-a2ui';
import { A2UISurfaces, createA2UIRenderer } from '@robota-sdk/agent-a2ui/react';
import { createRoot } from 'react-dom/client';

const renderer = createA2UIRenderer({
  allowedActions: ['pick'],
  onAction(event) {
    const part = toA2UIActionPart(event);
    const selection = part.data[0].action.context?.choice;
    if (selection !== 'morning' && selection !== 'afternoon') return;
    renderer.apply([
      {
        version: '1.0',
        updateDataModel: { surfaceId: 'agenda', path: '/question', value: 'Selected ' + selection },
      },
    ]);
  },
});

const part = {
  metadata: { mimeType: 'application/a2ui+json' },
  data: [
    { version: '1.0', createSurface: { surfaceId: 'agenda', catalogId: A2UI_BASIC_CATALOG } },
    {
      version: '1.0',
      updateDataModel: { surfaceId: 'agenda', path: '/question', value: 'When should we meet?' },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId: 'agenda',
        components: [
          { id: 'root', component: 'Column', children: ['prompt', 'early', 'late'] },
          { id: 'prompt', component: 'Text', text: { '@path': '/question' } },
          {
            id: 'early',
            component: 'Button',
            child: 'first',
            action: { event: { name: 'pick', context: { choice: 'morning' } } },
          },
          { id: 'first', component: 'Text', text: 'Morning' },
          {
            id: 'late',
            component: 'Button',
            child: 'second',
            action: { event: { name: 'pick', context: { choice: 'afternoon' } } },
          },
          { id: 'second', component: 'Text', text: 'Afternoon' },
        ],
      },
    },
  ],
};
renderer.applyPart(part);
const container = document.querySelector('main');
if (container) createRoot(container).render(<A2UISurfaces renderer={renderer} />);
