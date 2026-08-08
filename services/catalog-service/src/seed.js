// catalog seed: 2 movies, 1 theatre, 2 screens, 4 shows, 30 seats/screen
const path = require("path");
const { getPool } = require("@cinemaseat/shared");

(async () => {
  await require(path.join(__dirname, "migrate.js"))();
  const pool = getPool();

  const movieCount = await pool.query("SELECT count(*)::int FROM catalog.movies");
  if (movieCount.rows[0].count > 0) {
    process.stdout.write("[catalog] seed: data already present, skipping\n");
    process.exit(0);
  }

  await pool.query("BEGIN");
  try {
    const m1 = await pool.query(
      `INSERT INTO catalog.movies(title, description, duration_min, poster_url)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      ["Inception", "A thief who steals corporate secrets through dream-sharing.", 148, "https://example.com/inception.jpg"]
    );
    const m2 = await pool.query(
      `INSERT INTO catalog.movies(title, description, duration_min, poster_url)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      ["Interstellar", "A team of explorers travel through a wormhole in space.", 169, "https://example.com/interstellar.jpg"]
    );

    const t1 = await pool.query(
      `INSERT INTO catalog.theatres(name, city, address) VALUES ($1,$2,$3) RETURNING id`,
      ["PVR ICON", "Mumbai", "Phoenix Mall, Lower Parel"]
    );

    const s1 = await pool.query(
      `INSERT INTO catalog.screens(theatre_id, name, rows_count, cols_count) VALUES ($1,$2,$3,$4) RETURNING id`,
      [t1.rows[0].id, "Screen 1", 5, 6]
    );
    const s2 = await pool.query(
      `INSERT INTO catalog.screens(theatre_id, name, rows_count, cols_count) VALUES ($1,$2,$3,$4) RETURNING id`,
      [t1.rows[0].id, "Screen 2", 5, 6]
    );

    // 30 seats each, A1..A6, B1..B6, ..., E1..E6
    async function seedSeats(screenId) {
      const rows = ["A", "B", "C", "D", "E"];
      for (const r of rows) {
        for (let c = 1; c <= 6; c++) {
          await pool.query(
            `INSERT INTO catalog.seats(screen_id, row_label, col_number, seat_label) VALUES ($1,$2,$3,$4)`,
            [screenId, r, c, `${r}${c}`]
          );
        }
      }
    }
    await seedSeats(s1.rows[0].id);
    await seedSeats(s2.rows[0].id);

    // 4 shows - 2 today, 2 tomorrow, different movies/screens
    const today = new Date();
    today.setMinutes(0, 0, 0);
    const shows = [
      { movie: m1.rows[0].id, screen: s1.rows[0].id, hours: 14, price: 35000 },
      { movie: m1.rows[0].id, screen: s1.rows[0].id, hours: 19, price: 45000 },
      { movie: m2.rows[0].id, screen: s2.rows[0].id, hours: 15, price: 35000 },
      { movie: m2.rows[0].id, screen: s2.rows[0].id, hours: 20, price: 45000 },
    ];
    for (let day = 0; day < 2; day++) {
      for (const sh of shows) {
        const at = new Date(today);
        at.setDate(at.getDate() + day);
        at.setHours(sh.hours);
        await pool.query(
          `INSERT INTO catalog.shows(movie_id, screen_id, starts_at, price_cents) VALUES ($1,$2,$3,$4)`,
          [sh.movie, sh.screen, at.toISOString(), sh.price]
        );
      }
    }
    await pool.query("COMMIT");
    process.stdout.write("[catalog] seed done\n");
    process.exit(0);
  } catch (e) {
    await pool.query("ROLLBACK");
    process.stderr.write(`[catalog] seed failed: ${e.message}\n`);
    process.exit(1);
  }
})();