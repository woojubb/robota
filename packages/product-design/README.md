# Product design

Use this private package in graphical products. React hosts import
`@robota-sdk/product-design/styles.css` and render `ProductTheme`. Native hosts load
`@robota-sdk/product-design/foundation.css` to embed the same theme without fonts or a runtime.
For either host, import `@robota-sdk/product-design/workspace.css` after the theme and before
product layout. Set `data-pd-palette="blue"` on the document element for a warm canvas with
blue controls or `data-pd-palette="graphite"` for neutral workspaces. Include the attribute in
the HTML shell so static pages, sign-in and dialogs follow the system color scheme from first paint.

In the blue palette, pair `--pd-accent` with `--pd-on-accent` for primary actions and
`--pd-selected` with `--pd-link` for selected navigation. Use `--pd-highlight` for decorative
details and `--pd-warm-ink` on `--pd-warm` for readable time or attention cues.
Always give status and errors visible labels.

| Element | Shared class | State supplied by the host |
| --- | --- | --- |
| Button or action link | `pd-action` | Secondary by default. Set `data-pd-variant` to `primary`, `quiet` or `danger`. Use `data-pd-size="small"` for compact actions. |
| Navigation link | `pd-nav-item` | Set `aria-current="page"` on the current destination. |
| Label and help text | `pd-field` | Associate the label and description with the control. |
| Text input, select or textarea | `pd-input` | Set `aria-invalid` on validation failure. |
| Group or dialog | `pd-panel`, `pd-dialog` | Set the content layout, accessible name and dialog focus behavior. |
| Feedback | `pd-notice` | Use `role="status"` for updates or `role="alert"` for an urgent error. |

Keep native behavior and event handlers in the host. A disabled appearance does not prevent
navigation or authorize an operation. Use native disabled buttons where applicable.

When changing styles embedded in the console, regenerate its static module with
`pnpm --filter @robota-sdk/agent-platform-console run console` and run the console tests.
