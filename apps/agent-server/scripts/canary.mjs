#!/usr/bin/env node
// The hourly canary, with the canary project's key, which holds no operating power: an agent run through
// the production run API and a question to the guide agent of the visitor service, each as the people who
// depend on it would make it; whether anybody waits for the assistant; and how much of its room a backup
// takes. A failure, or a run that waited past
// the budget for an executor, is reported on the incidents issue and fails the workflow run, so an agent
// watching that issue acts on it. A day used up and a backup near its room are told there once a day.
import { checkAssistant } from './assistant-check.mjs';
import { checkGuide } from './guide-check.mjs';
import { noticesOf, tell } from './incident.mjs';
import { checkBackup, checkRun } from './run-check.mjs';

const API = 'https://api.robota.io';
const VISITOR_SERVICE = 'https://frontdesk.robota.io';
const ASSISTANT = 'https://desk.robota.io';
/** Starts took at most a few seconds across the measured deploys; a minute means executors are short. */
const START_BUDGET_S = 60;

const key = process.env.PLATFORM_CANARY_KEY;
if (!key) throw new Error('PLATFORM_CANARY_KEY is required');

async function run() {
  const waited = await checkRun(API, key);
  if (!Number.isFinite(waited)) throw new Error('it succeeded but reported no start time');
  if (waited > START_BUDGET_S)
    throw new Error(
      `it waited ${waited.toFixed(1)} s to start, past the ${START_BUDGET_S} s budget`,
    );
  return `succeeded after waiting ${waited.toFixed(1)} s to start`;
}

const failures = [];
async function attempt(what, check) {
  try {
    const came = await check();
    console.log(`${what}: ${came}`);
    return came;
  } catch (error) {
    failures.push({ what, error });
    return undefined;
  }
}
await attempt('The canary run', run);
const guide = await attempt('A question to the guide agent of Robota Front Desk', () =>
  checkGuide(VISITOR_SERVICE),
);
await attempt('The check of the assistant Desk', () => checkAssistant(ASSISTANT));
const backup = await attempt('Reading how much of its room a backup takes', () =>
  checkBackup(API, key),
);
await tell({ failures, notices: noticesOf({ guide, backup }) }, process.env);
if (failures.length > 0) process.exit(1);
