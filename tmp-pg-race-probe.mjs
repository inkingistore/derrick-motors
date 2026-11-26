import pg from 'pg';

const url = process.env.RACE_DB_URL;
if (!url) { console.error('RACE_DB_URL missing'); process.exit(1); }

const { Client } = pg;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function oneRound(round) {
  const a = new Client({ connectionString: url });
  const b = new Client({ connectionString: url });
  await Promise.all([a.connect(), b.connect()]);
  try {
    await a.query('DROP TABLE IF EXISTS race_probe');
    const results = await Promise.allSettled([
      a.query('CREATE TABLE IF NOT EXISTS race_probe (id SERIAL PRIMARY KEY, note TEXT)'),
      b.query('CREATE TABLE IF NOT EXISTS race_probe (id SERIAL PRIMARY KEY, note TEXT)'),
    ]);
    const errs = results.filter((r) => r.status === 'rejected').map((r) => ({ code: r.reason.code, msg: String(r.reason.message).split('\n')[0] }));
    // Now race an ADD COLUMN (one wins, the other should be 42701 or no-op).
    await a.query('ALTER TABLE race_probe ADD COLUMN IF NOT EXISTS extra TEXT').catch(() => {});
    const colResults = await Promise.allSettled([
      a.query('ALTER TABLE race_probe ADD COLUMN extra2 TEXT'),
      b.query('ALTER TABLE race_probe ADD COLUMN extra2 TEXT'),
    ]);
    const colErrs = colResults.filter((r) => r.status === 'rejected').map((r) => ({ code: r.reason.code, msg: String(r.reason.message).split('\n')[0] }));
    return { round, createErrors: errs, addColumnErrors: colErrs };
  } finally {
    await Promise.allSettled([a.end(), b.end()]);
  }
}

const rounds = [];
for (let i = 0; i < 12; i++) {
  rounds.push(await oneRound(i + 1));
  await sleep(10);
}
const createFailures = rounds.filter((r) => r.createErrors.length);
const columnFailures = rounds.filter((r) => r.addColumnErrors.length);
console.log(JSON.stringify({ createFailureRounds: createFailures.length, columnFailureRounds: columnFailures.length, sampleCreate: createFailures[0], sampleColumn: columnFailures[0] }, null, 2));
