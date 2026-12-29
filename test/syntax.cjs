// Validate browser scripts and CommonJS separately; no application code runs.
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm'),
  { execFileSync } = require('node:child_process');
let count = 0;
function parse(file, script) {
  if (file.endsWith('scanner.js') && file.includes('tickets'))
    execFileSync(process.execPath, ['--input-type=module', '--check'], { input: script });
  else
    new vm.Script(
      /^(admin|public)\//.test(file) || file.endsWith('.html')
        ? script
        : require('node:module').wrap(script),
      { filename: file },
    );
  count++;
}
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['node_modules', 'vendor', 'coverage'].includes(entry.name))
      continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (/\.c?js$/.test(file)) parse(file, fs.readFileSync(file, 'utf8'));
    else if (file.endsWith('.html'))
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/<script(.*?)>([\s\S]*?)<\/script>/gi)) {
        if (!/type=.(?:application|module)/.test(m[1]) && m[2].trim()) parse(file, m[2]);
      }
  }
}
walk('.');
console.log(count, 'first-party scripts parsed');
