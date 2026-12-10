// Repair v2: use a function replacer so `$$` is not interpreted as an escape.
const fs = require('fs');
const path = 'setup_kalindosby_picker_schedule.sql';

const raw = fs.readFileSync(path, 'utf8');
const text = raw.replace(/\r\n/g, '\n');

const fixed = text
  .replace(/^DO \$$/gm, () => 'DO $$')
  .replace(/^END \$;$/gm, () => 'END $$;');

fs.writeFileSync(path, fixed.replace(/\n/g, '\r\n'), 'utf8');

const check = fs.readFileSync(path, 'utf8').split(/\r\n/);
check.forEach((l, i) => {
  if (l.includes('$')) console.log((i + 1) + ': ' + JSON.stringify(l));
});
