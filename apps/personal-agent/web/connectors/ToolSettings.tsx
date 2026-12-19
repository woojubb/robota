/** The person's choices about what each tool of a service may do. */
import type { IConnectorToolView, TToolAccess } from '../../src/connectors/contract.js';

const DECISIONS: readonly { readonly value: TToolAccess | 'default'; readonly label: string }[] = [
  { value: 'default', label: 'What the service says' },
  { value: 'read', label: 'Treat as reading' },
  { value: 'write', label: 'Ask me every time' },
  { value: 'blocked', label: 'Never allow' },
];

function ToolRow({
  tool,
  onDecide,
}: {
  readonly tool: IConnectorToolView;
  readonly onDecide: (decision: TToolAccess | null) => void;
}): React.ReactElement {
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-[12.5px]">{tool.name}</p>
        {tool.description !== undefined && (
          <p className="truncate text-[12px] text-muted-foreground">{tool.description}</p>
        )}
      </div>
      <select
        aria-label={`What ${tool.name} may do`}
        className="rounded-md border border-border bg-background px-1.5 py-1 text-[12.5px]"
        value={tool.decision ?? 'default'}
        onChange={(event) =>
          onDecide(event.target.value === 'default' ? null : (event.target.value as TToolAccess))
        }
      >
        {DECISIONS.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </li>
  );
}

export function ToolGroup({
  title,
  note,
  tools,
  onDecide,
}: {
  readonly title: string;
  readonly note: string;
  readonly tools: readonly IConnectorToolView[];
  readonly onDecide: (tool: string, decision: TToolAccess | null) => void;
}): React.ReactElement | null {
  if (tools.length === 0) return null;
  return (
    <section aria-label={title} className="mt-2">
      <h3 className="text-[13px] font-semibold">
        {title} <span className="font-normal text-muted-foreground">— {note}</span>
      </h3>
      <ul className="divide-y divide-border">
        {tools.map((tool) => (
          <ToolRow
            key={tool.name}
            tool={tool}
            onDecide={(decision) => onDecide(tool.name, decision)}
          />
        ))}
      </ul>
    </section>
  );
}
