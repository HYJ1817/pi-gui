// Read the existing canonical parser; no second list of suites or group rules.
import fs from 'node:fs';
import { createTestGroupPlan, validateTestGroupPlan, testFilesForCommand } from '../../scripts/test-group-plan.mjs';

const plan = createTestGroupPlan({ packageJson: JSON.parse(fs.readFileSync('package.json', 'utf8')) });
validateTestGroupPlan(plan);
const files = new Map();
for (const command of plan.leaves) {
  for (const file of testFilesForCommand(command)) files.set(file, [...(files.get(file) || []), command]);
}
console.log(JSON.stringify({ leaves: plan.leaves.length, uniqueCommands: new Set(plan.leaves).size,
  groups: Object.fromEntries(plan.byGroup.entries().map(([name, commands]) => [name, commands.length])),
  uniqueTestFiles: files.size, multiInvocationFiles: [...files].filter(([, commands]) => commands.length > 1),
  scope: 'Exact expansion and group union; does not assert all standalone drivers belong in canonical.' }, null, 2));
