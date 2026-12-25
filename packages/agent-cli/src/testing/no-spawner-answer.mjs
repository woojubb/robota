// A child that never reads the inherited pair and never reports readiness, and says so once it runs.
process.stderr.write('No answer will come.\n');
setInterval(() => {}, 1_000);
