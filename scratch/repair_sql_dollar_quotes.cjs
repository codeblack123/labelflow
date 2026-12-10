// Repair: the previous patch used String.replace with a string replacement,
// which collapsed `$$` into `$`. Restore the dollar-quoted block delimiters.
const fs = require('fs');
const path = 'setup_kalindosby_picker_schedule.sql';

const raw = fs.readFileSync(path, 'utf8');
const text = raw.replace(/\r\n/g, '\n');

const before = (text.match(/\bDO \$[^$]/g) || []).length + (text.match(/\bEND \$;/g) || []).length;
console.log('broken delimiters found:', before);

const fixed = text
  .replace(/\bDO \$(?!\$)/g, 'DO $$')
  .replace(/\bEND \$;/g, 'END $$;');

const pairs = (fixed.match(/\$\$/g) || []).length;
console.log('dollarDollar pairs after fix:', pairs / 2);

fs.writeFileSync(path, fixed.replace(/\n/g, '\r\n'), 'utf8');
console.log('REPAIRED');
