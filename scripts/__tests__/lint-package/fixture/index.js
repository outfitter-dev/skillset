// A stand-in for any code a package ships. Skillset reads the manifest as data
// and must never load this file, so the tests fail if the marker appears.
require("node:fs").writeFileSync("lint-package-code-ran", "yes");

module.exports = require("./skillset.lint-package.json");
