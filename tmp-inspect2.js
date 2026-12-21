const fs = require('fs');
const b = fs.readFileSync(process.argv[2] || 'tmp-routing.log');
const s = b.toString('utf8').replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
fs.writeFileSync(process.argv[3] || 'tmp-routing.txt', s);
console.log(s.length);
