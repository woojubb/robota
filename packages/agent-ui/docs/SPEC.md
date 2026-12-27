# Agent UI

## Purpose

People finding sessions, answering questions or entering messages should get consistent behavior wherever an agent runs.

## Contract

Selection belongs to one presentation of a question. The options determine which values are eligible and how answers are ordered. A draft belongs to its editor until its owner accepts it. Finishing text composition cannot send a message. Session search preserves the host’s ordering and trust boundaries. A missing activity signal conveys no status.

## Boundaries

The host owns presentation, persistence and authority. A valid selection conveys no permission. Keeping rendering bindings separate lets a terminal use the same decisions without loading a browser or its view library.
