const { runMigrations } = require("@cinemaseat/shared");
const path = require("path");

(async () => {
  try {
    await runMigrations(path.join(__dirname, "..", "migrations"));
    process.stdout.write("[catalog] migrations done\n");
    process.exit(0);
  } catch (e) {
    process.stderr.write(`[catalog] migrate failed: ${e.message}\n`);
    process.exit(1);
  }
})();