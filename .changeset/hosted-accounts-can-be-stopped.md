---
'@robota-sdk/agent-platform': minor
---

An operator disables an account by its id or address (`POST /v1/accounts/disable`, and `/enable` to let it work again): it has no session, keys, runs or mail, its projects are suspended, and its address cannot have another account, also after the account is deleted. A member's usage view adds `account`, what the account used today over all its projects with its limits, and `sharedUsedUp`, the capabilities whose shared free capacity is used up; `memberCeilings` gives a host those limits. A backup leaves out unconfirmed addresses and revoked keys, and `GET /v1/backup/size` tells an operator's project how large one would be. A project has at most 20 active keys and 200 in all, and the connections of an account's projects take at most 64 KiB together. A refused body names the unknown field, and a refused run id the rule it broke.
