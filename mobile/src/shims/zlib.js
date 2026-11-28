'use strict';
const { gunzipSync: gz, inflateSync: inf } = require('fflate');
module.exports = {
  gunzipSync: (b) => Buffer.from(gz(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))),
  inflateSync: (b) => Buffer.from(inf(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)))
};
