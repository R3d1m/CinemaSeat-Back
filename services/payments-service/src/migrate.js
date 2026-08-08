const { runMigrations } = require("@cinemaseat/shared");
const path = require("path");

(async () => {
  try {
    await runMigrations(path.join(__dirname, "..", "migrations"));
    process.stdout.write("[payments] migrations done\n");
    process.exit(0);
  } catch (e) {
    process.stderr.write(`[payments] migrate failed: ${e.message}\n`);
    process.exit(1);
  }
})();