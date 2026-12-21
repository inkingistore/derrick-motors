const fs = require('fs');
const p = process.argv[2];
const s = fs.readFileSync(p, 'utf8');
if (process.argv[3] === 'lines') {
  const a = parseInt(process.argv[4]), b = parseInt(process.argv[5]);
  const L = s.split('\n');
  for (let i = a; i <= Math.min(b, L.length); i++) console.log(i + ': ' + L[i]);
} else {
  console.log(s);
}
