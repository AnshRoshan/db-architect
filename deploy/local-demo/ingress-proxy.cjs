// Local synthetic demo ingress only. This is a fixed TCP relay, not a
// forward proxy; the incoming bytes cannot select a destination.
"use strict";
const net = require("node:net");

const server = net.createServer({ allowHalfOpen: true }, (client) => {
  const upstream = net.createConnection({ host: "app", port: 3000, allowHalfOpen: true });
  const close = () => { client.destroy(); upstream.destroy(); };
  client.on("error", close);
  upstream.on("error", close);
  client.setTimeout(120_000, close);
  upstream.setTimeout(120_000, close);
  client.pipe(upstream);
  upstream.pipe(client);
});
server.maxConnections = 128;
server.on("error", () => process.exit(1));
server.listen(3000, "0.0.0.0");
