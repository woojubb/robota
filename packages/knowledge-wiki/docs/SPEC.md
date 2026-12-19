# knowledge-wiki

## Purpose

What an agent remembers about one person, as pages of statements that say where each came from: the rules of keeping, replacing and forgetting them, finding them again, and the check that keeps secrets out. The personal agent keeps it in files and the hosted assistant in its own database; both keep to the same rules.

## Contract

- A statement is kept with who said or where it was read, and from when to when it held. One that is replaced is retired and not overwritten, so a page can still say what was true before.
- Nothing is written before the host's own check has seen the statement, the title and the reference. A refusal says what it is about, in an error the host chooses.
- What is forgotten is gone from every page, from every link and from the log, which is also the case for a page whose name was the fact. A host that keeps copies elsewhere is handed what was removed, after the wiki no longer holds it; if it fails there, the forgetting stands and the failure is told.
- A change is never lost to another one made at the same time.
- What was read somewhere is marked as such whenever it is shown to a model, and no statement can be laid out to pass for another.
- A secret is judged by the value a text carries, known by its shape or said in prose: naming a password is not a secret, giving it is. This is a heuristic, so no host may promise that secrets are never kept.

## Invariants

- The rules are functions of the pages and touch no store. The wiki whose store makes it wait and the one whose store answers at once carry out the same change.
- Over a store that answers at once a change is a single step: it commits or fails with whatever the host writes beside it.
- It runs wherever a Worker runs and depends on the service kit alone, so a service takes in nothing of an SDK.
- The tables belong to this package and their versions to each app that has them: a change of a table is a new step in the schema of every one of them.

## Non-goals

- No tools, routes or texts for people: what a model or a page is offered is each host's own.
- No extraction of facts from a conversation, and no summary of one.
- Not an index for many people or many documents; one person's pages are read whole.

## Design decisions

- **Two faces over one set of rules** instead of a wiki that always waits: the hosted assistant has to remember a fact and note in the same transaction that the call was carried out, while a store of files may take its time. A store that answers at once also serves the wiki that waits.
- **The host says how strict the check is.** An agent that reads mail on its own keeps away from everything that sounds like a secret; an assistant that is told things would then refuse to remember that a password has to be changed.
- **Ranked by words, and by pairs of characters in scripts that need it.** Whole words alone are easier to follow, but miss a Korean noun as soon as a particle follows it.
- **A page is one row or one file**, not a table of statements: forgetting and linking work on pages, and a person's pages are small.
- **The shapes of credentials are written down here and not taken from the SDK**, whose own check also refuses the vocabulary and would bring the SDK into a service. The personal agent, which has both, holds the two against each other in a test.
