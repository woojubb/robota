---
'@robota-sdk/agent-ui-terminal': patch
'@robota-sdk/agent-ui-web': patch
---

The React types that the declarations of these packages import are named as an optional peer, `@types/react`. An application that checks declaration files (without `skipLibCheck`) installs `@types/react` beside the package, and the package finds that copy also where a package manager keeps each package in a directory of its own.
