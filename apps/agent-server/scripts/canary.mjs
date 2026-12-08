#!/usr/bin/env node
// The hourly canary: one model turn through the production run API with the canary project's key. A turn
// that fails, or that waited past the budget for an executor, is reported on the incidents issue and fails
// the workflow run, so an agent watching that issue acts on it.
import { checkRun } from './run-check.mjs';

const API = 'https://api.robota.io';
/** Starts took at most a few seconds across the measured deploys; a minute means executors are short. */
const START_BUDGET_S = 60;

const key = process.env.PLATFORM_CANARY_KEY;
if (!key) throw new Error('PLATFORM_CANARY_KEY is required');

let problem;
try {
  const waited = await checkRun({ api: API, token: key, runs: '/v1/runs' });
  console.log(`canary: a turn succeeded after waiting ${waited.toFixed(1)} s to start`);
  if (!Number.isFinite(waited)) problem = 'A succeeded turn reported no start time.';
  else if (waited > START_BUDGET_S)
    problem = `A turn waited ${waited.toFixed(1)} s to start, past the ${START_BUDGET_S} s budget.`;
} catch (error) {
  problem = `The canary turn failed: ${error.message}`;
}
if (problem) {
  console.error(problem);
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID } = process.env;
  const issue = process.env.INCIDENTS_ISSUE;
  if (GITHUB_TOKEN && GITHUB_REPOSITORY && issue) {
    const run = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
    const response = await fetch(
      `https://api.github.com/repos/${GITHUB_REPOSITORY}/issues/${issue}/comments`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${GITHUB_TOKEN}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          body: `**Canary, ${new Date().toISOString()}:** ${problem}\n\nRun: ${run}`,
        }),
      },
    );
    if (!response.ok) console.error(`The incidents issue refused the report: ${response.status}`);
  }
  process.exit(1);
}
