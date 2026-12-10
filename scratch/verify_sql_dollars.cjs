const fs = require('fs');
const s = fs.readFileSync('setup_kalindosby_picker_schedule.sql', 'utf8');
const dollars = s.split('$$').length - 1;
console.log('dollar_tokens:', dollars, '| even:', dollars % 2 === 0);
const broken = (s.match(/\$\s+;/g) || []).length;
console.log('broken_dollar_semicolon:', broken);
const lines = s.split(/\r?\n/);
lines.forEach((l, i) => {
  if (/^\s*(DO|END)\s*\$\$/.test(l)) console.log((i + 1) + ': ' + l.trim());
});
console.log('total_lines:', lines.length);
