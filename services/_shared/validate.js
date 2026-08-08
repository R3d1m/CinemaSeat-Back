// zod-backed request validators (body, query, params)
const { z } = require("zod");

function validate(schema, source = "body") {
  return (req, res, next) => {
    const r = schema.safeParse(req[source]);
    if (!r.success) {
      return res.status(400).json({
        error: "validation_failed",
        details: r.error.issues.map((i) => ({ path: i.path.join("."), msg: i.message })),
      });
    }
    req[source] = r.data;
    next();
  };
}

module.exports = { validate, z };