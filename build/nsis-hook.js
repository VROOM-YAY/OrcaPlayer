'use strict';
// Ensures NSIS template include paths stay well below the 260-char Win32 MAX_PATH limit
// of 32-bit makensis.exe when building inside deeply nested workspace directories.
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = async function () {
  try {
    const nsisUtil = require('app-builder-lib/out/targets/nsis/nsisUtil');
    if (nsisUtil && nsisUtil.nsisTemplatesDir && nsisUtil.nsisTemplatesDir.length > 160) {
      const linkPath = path.join(os.tmpdir(), 'orca-nsis-tpl');
      if (!fs.existsSync(linkPath)) {
        fs.symlinkSync(nsisUtil.nsisTemplatesDir, linkPath, 'junction');
      }
      nsisUtil.nsisTemplatesDir = linkPath;
    }
  } catch (_) {}
};
