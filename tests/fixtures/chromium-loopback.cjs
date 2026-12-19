'use strict';
const { once } = require('node:events');

// Windows can assign these ports to a listener on port 0. Chromium rejects
// them before making the request, even for loopback. Keep the accepted socket.
const blocked = new Set([1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6697, 10080]);

module.exports = async function listenForChromium(server) {
  for (let attempt = 0; attempt < 16; attempt++) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    if (!blocked.has(port)) return 'http://127.0.0.1:' + port;
    await new Promise(resolve => server.close(resolve));
  }
  throw Error('Could not bind a Chromium-safe fixture port');
};
