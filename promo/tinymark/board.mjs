// Test reporter: one line per test, nothing else.
export default async function* board(source) {
  let pass = 0, fail = 0;
  for await (const { type, data } of source) {
    if (type === 'test:pass' && !data.name.endsWith('.js')) { pass++; yield `  \x1b[32m✔\x1b[0m ${data.name}\n`; }
    if (type === 'test:fail' && !data.name.endsWith('.js')) { fail++; yield `  \x1b[31m✖\x1b[0m \x1b[2m${data.name}\x1b[0m\n`; }
  }
  yield `\n  \x1b[1m${pass} passing\x1b[0m${fail ? `  \x1b[31m${fail} failing\x1b[0m` : ''}\n`;
}
