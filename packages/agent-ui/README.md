# @robota-sdk/agent-ui

Share the rules for answering questions and composing messages across independent renderers. The main entry works without a DOM, React or a session transport.

```ts
import { createActionSelection } from '@robota-sdk/agent-ui';

const question = createActionSelection({
  options: [{ value: 'lint' }, { value: 'tests' }],
  minSelect: 1,
  maxSelect: 2,
});
const answer = question.toggle('tests').toggle('lint');
if (answer.canSubmit) console.log(answer.values); // ['lint', 'tests']
```

Create a selection for each presented question. Only offered values count, including for defaults. The host must still validate the answer and authorize the action.

In a browser, pass the native keyboard event to `messageKey` before handling a command menu or submitting a draft. The optional [React entry](docs/README.md) connects these rules to a controlled textarea.

## Find a session

`filterSessionSummaries(rows, { query: 'release', activity: 'needs-input' })` returns matching rows in host order. The query searches each name, first request title, reply preview and ID. Omit `activity` for all rows or choose `working` to follow active turns. Pass only summaries the viewer may read. Supply activity from a current host listing and use `sessionActivity(row)` for the corresponding labels.
