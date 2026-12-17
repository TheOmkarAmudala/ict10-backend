'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = async () => {
  const dir = process.env.ICT10_HITS_DIR || path.join(os.tmpdir(), 'ict10-route-hits');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
};
