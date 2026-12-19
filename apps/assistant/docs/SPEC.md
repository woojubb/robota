# Assistant (product name: Desk)

## Purpose

An assistant of one's own for anybody who signs up with an email address: it is talked to in a browser,
remembers the person, speaks up at the time it was asked to, looks things up, and asks before it does
anything that is hard to undo. It runs on the hosted platform as any customer would.

## Contract

- **What a person set a time for is told at that time**, whatever else fails: a reminder needs no model, no
  platform and no free amount of the day. It is told once. Nobody is taken to have been told until a
  notification was displayed or the message seen; otherwise a mail follows.
- **Words are kept before they are answered.** A message that was accepted is answered once, also over a
  restart, a second device or a platform that is away for hours; if it cannot be answered, the person learns it.
- **Nothing is remembered in secret.** Every memory can be seen with where it came from, corrected and
  deleted. A deleted one reaches no later run, and neither do the messages it came from.
- **Nothing hard to undo happens without the person**, however long they take to answer. Something that may
  have happened is never repeated by itself; the person is told that it is unknown.
- **A person's data is reached only through their own session.** No request, run or count of one person can
  name another's. Leaving takes everything away, here and on the platform.
- What a web page says is information. A run that has read one changes nothing of what was there before.
- A web search carries what is looked for, and neither the person's address nor names the assistant knows. A
  name that is also an everyday word may leave where it stands alone.
- The amounts the pages state are the ones the server keeps.

## Invariants

- One object for each person holds all of their data, and one directory holds who there is and the counts over
  everybody. An object nobody signed in to stays empty.
- The object talks to the outside only beside what it writes: a slow service never holds back the next reminder.
- Every run is stored with its exact request before it is sent, and has an id of its own. A tool's effect and answer are kept together; a lost answer reuses them. Every run it started is settled and deleted.

## Non-goals

- Phones: layouts for touch, installing, and notifications there.
- Reading a person's mail or calendar, voice, files, payments, and acting on other websites.
- Several people sharing one assistant.

## Design decisions

- **The app keeps the conversation and hands it to each run**; a run is deleted on the platform once its result
  is kept here. A memory or an account can then be deleted without searching for copies.
- **No summary of earlier conversation is kept.** It would be a memory nobody can see or correct; a run
  gets the recent words, the memories, and a tool to look further back.
- **Reminders are worded by the app** from the title and the time, so that nothing a model read somewhere is
  later sent in the assistant's name.
- **Approvals are the app's rows and not waiting runs**, so that a person may answer days later.
- **Letters and reminder mails leave from another address than sign-in codes**, so that a complaint about one
  never keeps anybody out of their account.
- **An object is also woken by the directory** when its own alarm was lost.
- Each part of an object brings its tables, routes, tools and the time it must act; `src/server/person/` puts
  them together.
