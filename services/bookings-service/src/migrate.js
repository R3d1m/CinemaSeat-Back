const { runMigrations } = require("@cinemaseat/shared");
const path = require("path");

(async () => {
  try {
    await runMigrations(path.join(__dirname, "..", "migrations"));
    process.stdout.write("[bookings] migrations done\n");
    process.exit(0);
  } catch (e) {
    process.stderr.write(`[bookings] migrate failed: ${e.message}\n`);
    process.exit(1);
  }
})();