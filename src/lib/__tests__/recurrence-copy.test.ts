// S-18: kairos-mcp builds the next copy of a repeating task on the server with the same rules
// as the device. supabase/functions/_shared/recurrence.ts must stay a byte-identical copy of
// src/lib/recurrence.ts: after editing the original, run
//   cp src/lib/recurrence.ts supabase/functions/_shared/recurrence.ts
// Jest runs in Node; the app's TypeScript setup has no Node types, so the two globals used are declared here.
declare const require: (id: string) => { readFileSync(path: string, encoding: 'utf8'): string };
declare const __dirname: string;

const { readFileSync } = require('fs');
const root = `${__dirname}/../../..`;

it('the edge functions use a byte-identical copy of recurrence.ts', () => {
  const original = readFileSync(`${root}/src/lib/recurrence.ts`, 'utf8');
  const copy = readFileSync(`${root}/supabase/functions/_shared/recurrence.ts`, 'utf8');
  expect(copy === original).toBe(true);
});

export {};
