const fs = require('node:fs');
const path = require('node:path');

const sourceDirectory = path.resolve(__dirname, '../src/database/migrations');
const outputDirectory = path.resolve(__dirname, '../dist/database/migrations');

if (!fs.existsSync(sourceDirectory)) {
  throw new Error(`Migration source directory not found: ${sourceDirectory}`);
}

const migrationFiles = fs.readdirSync(sourceDirectory)
  .filter((file) => /^\d{8}_\d{3}_[a-z0-9_-]+\.sql$/i.test(file))
  .sort();

if (migrationFiles.length === 0) {
  throw new Error('No backend SQL migration files found to copy.');
}

fs.mkdirSync(outputDirectory, { recursive: true });
for (const existing of fs.readdirSync(outputDirectory)) {
  if (existing.endsWith('.sql')) {
    fs.unlinkSync(path.join(outputDirectory, existing));
  }
}
for (const file of migrationFiles) {
  fs.copyFileSync(path.join(sourceDirectory, file), path.join(outputDirectory, file));
}

console.log(`Copied ${migrationFiles.length} backend SQL migration file(s) to dist.`);
