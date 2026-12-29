// CloudLinux/Passenger loads the configured startup file with require().
// Import the ESM application asynchronously, then invoke its guarded startup.
'use strict'

import('./index.js')
  .then(({ startServer }) => startServer())
  .catch(() => {
    console.error('HELATRAK startup failed. Check production configuration and database availability.')
    process.exitCode = 1
  })
