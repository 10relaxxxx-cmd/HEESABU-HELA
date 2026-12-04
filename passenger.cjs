'use strict'

import('./server/index.js')
  .then(({ startServer }) => {
    if (typeof startServer !== 'function') {
      throw new TypeError('The API server does not export startServer().')
    }
    return startServer()
  })
  .catch(() => {
    process.stderr.write('HESABU HELA Passenger startup failed. Check the hosting configuration.\n', () => {
      process.exit(1)
    })
  })
