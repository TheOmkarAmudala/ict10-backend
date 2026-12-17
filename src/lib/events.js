'use strict';
const { EventEmitter } = require('events');

// In-process bus for live score updates (Server-Sent Events). For several API instances,
// back this with Redis pub/sub as the report recommends.
const bus = new EventEmitter();
bus.setMaxListeners(1000);

module.exports = { bus };
