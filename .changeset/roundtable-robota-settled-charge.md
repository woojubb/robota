---
'@robota-sdk/agent-roundtable-robota': minor
---

A settled call's usage is read from the journal's own records: its tokens from the model response and its charge from the call's `model-charge` record, so a recovered attempt reports the same amounts. `settledCallPricing` stores that charge as the call's cost. A response journaled without its charge record settles with no charge, so a cost budget keeps that call's bound counted.
